// A nonogram solver for make.fun's nonogram-solver-01-run-20261202.
//
// puzzle.txt holds: line 0 "width height", then the row clues top to bottom, then the column
// clues left to right; a clue line "0" means no blocks. The answer is /output/<id>/solution.txt,
// one line a row, '#' for a filled cell and '.' for an empty one.
//
// Each line is solved by a dynamic program over the states (blocks placed, cells consumed): the
// forward table counts the ways the first blocks fit in the first cells, the backward table the
// rest in the last cells, and a cell that every placement covers is filled while a cell that no
// placement covers is empty. Only the lines whose cells changed are solved again, so a guess
// costs a few lines rather than the whole grid.
//
// When propagation runs out, the search branches on one unknown cell and tries its two values,
// deepest first, undoing each branch exactly.
//
// The budget is counted in work units, never in clock time, so the two runs of this program on
// one set produce the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work units: one per (blocks + 1) * (cells + 1) of line solving. Calibrated on the practice set
// (40 million units cost about 1.3 seconds on the largest puzzles) so that the ten puzzles
// together stay well inside the 60 second wall the rules allow.
const WORK_SMALL = 200000;
const WORK_MED = 8000000;
const WORK_LARGE = 60000000;
const WORK_TOTAL = 300000000;

interface Puzzle {
  w: number;
  h: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const head = lines[0]!.trim().split(/\s+/).map(Number);
  const w = head[0]!;
  const h = head[1]!;
  const clue = (line: string): number[] => {
    const t = line.trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  for (let i = 0; i < h; i++) rows.push(clue(lines[1 + i] ?? '0'));
  const cols: number[][] = [];
  for (let i = 0; i < w; i++) cols.push(clue(lines[1 + h + i] ?? '0'));
  return { w, h, rows, cols };
}

// ---- state of the puzzle being solved ---------------------------------------------------

let W = 0;
let H = 0;
let STRIDE = 0;
let grid = new Uint8Array(0);
let rowClue: number[][] = [];
let colClue: number[][] = [];
let rowUnknown = new Int32Array(0);
let colUnknown = new Int32Array(0);
let unknownCount = 0;

let work = 0;
let workCap = 0;
let workTotal = 0;
let workTotalCap = 0;

let fw = new Int32Array(0);
let bw = new Int32Array(0);
let pe = new Int32Array(0);
let dif = new Int32Array(0);
let canFill = new Uint8Array(0);
let canEmpty = new Uint8Array(0);
let colBuf = new Uint8Array(0);
let changedLocal = new Int32Array(0);
let changedGlobal = new Int32Array(0);
let changedCount = 0;
let trail = new Int32Array(0);
let trailTop = 0;

let queue: number[] = [];
let qHead = 0;
let inQueue = new Uint8Array(0);

function allocate(p: Puzzle): void {
  W = p.w;
  H = p.h;
  grid = new Uint8Array(W * H);
  rowClue = p.rows;
  colClue = p.cols;
  rowUnknown = new Int32Array(H);
  colUnknown = new Int32Array(W);
  unknownCount = W * H;
  for (let y = 0; y < H; y++) rowUnknown[y] = W;
  for (let x = 0; x < W; x++) colUnknown[x] = H;
  const maxN = Math.max(W, H);
  STRIDE = maxN + 2;
  let maxK = 0;
  for (const clue of rowClue) if (clue.length > maxK) maxK = clue.length;
  for (const clue of colClue) if (clue.length > maxK) maxK = clue.length;
  fw = new Int32Array((maxK + 2) * STRIDE);
  bw = new Int32Array((maxK + 2) * STRIDE);
  pe = new Int32Array(STRIDE);
  dif = new Int32Array(STRIDE);
  canFill = new Uint8Array(maxN);
  canEmpty = new Uint8Array(maxN);
  colBuf = new Uint8Array(maxN);
  changedLocal = new Int32Array(maxN);
  changedGlobal = new Int32Array(W * H + 8);
  trail = new Int32Array(W * H + 8);
  trailTop = 0;
  inQueue = new Uint8Array(H + W);
  queue = [];
  qHead = 0;
}

// ---- one line --------------------------------------------------------------------------

/**
 * Fill the forward and backward tables for a line. The forward table says the first j blocks fit
 * in the first i cells, the backward table says the blocks j..k fit in the cells i..n. False when
 * the line has no placement at all.
 */
function computeTables(clue: number[], cells: Uint8Array, n: number): boolean {
  const k = clue.length;
  const stride = STRIDE;

  pe[0] = 0;
  for (let i = 1; i <= n; i++) pe[i] = pe[i - 1] + (cells[i - 1] === EMPTY ? 1 : 0);

  fw[0] = 1;
  for (let i = 1; i <= n; i++) fw[i] = cells[i - 1] !== FILLED && fw[i - 1] === 1 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const base = j * stride;
    const prev = (j - 1) * stride;
    const b = clue[j - 1]!;
    fw[base] = 0;
    for (let i = 1; i <= n; i++) {
      let t = 0;
      if (cells[i - 1] !== FILLED && fw[base + i - 1] === 1) t = 1;
      if (t === 0 && i >= b && pe[i] - pe[i - b] === 0 && (i === b || cells[i - b - 1] !== FILLED) && fw[prev + Math.max(0, i - b - 1)] === 1) t = 1;
      fw[base + i] = t;
    }
  }

  const kb = (k + 1) * stride;
  bw[kb + n + 1] = 1;
  for (let i = n; i >= 1; i--) bw[kb + i] = cells[i - 1] !== FILLED && bw[kb + i + 1] === 1 ? 1 : 0;
  for (let j = k; j >= 1; j--) {
    const base = j * stride;
    const next = (j + 1) * stride;
    const b = clue[j - 1]!;
    bw[base + n + 1] = 0;
    for (let i = n; i >= 1; i--) {
      let t = 0;
      if (cells[i - 1] !== FILLED && bw[base + i + 1] === 1) t = 1;
      const e = i + b - 1;
      if (t === 0 && e <= n && pe[e] - pe[i - 1] === 0 && (e === n || cells[e] !== FILLED) && bw[next + Math.min(n + 1, i + b + 1)] === 1) t = 1;
      bw[base + i] = t;
    }
  }

  return fw[k * stride + n] === 1;
}

/** Settle what the line's tables say. Returns the number of cells settled, or -1 on a dead end. */
function deduceLine(cells: Uint8Array, clue: number[], n: number): number {
  const k = clue.length;
  const stride = STRIDE;

  for (let i = 0; i <= n + 1; i++) dif[i] = 0;
  for (let j = 1; j <= k; j++) {
    const b = clue[j - 1]!;
    const prev = (j - 1) * stride;
    const next = (j + 1) * stride;
    for (let s = 1; s + b - 1 <= n; s++) {
      const e = s + b - 1;
      if (pe[e] - pe[s - 1] !== 0) continue;
      if (s !== 1 && cells[s - 2] === FILLED) continue;
      if (e !== n && cells[e] === FILLED) continue;
      if (fw[prev + Math.max(0, s - 2)] !== 1) continue;
      if (bw[next + Math.min(n + 1, e + 2)] !== 1) continue;
      dif[s]++;
      dif[e + 1]--;
    }
  }
  let acc = 0;
  for (let i = 1; i <= n; i++) {
    acc += dif[i];
    canFill[i - 1] = acc > 0 ? 1 : 0;
  }

  for (let i = 1; i <= n; i++) {
    let ok = 0;
    if (cells[i - 1] !== FILLED) {
      for (let j = 0; j <= k && ok === 0; j++) {
        if (fw[j * stride + (i - 1)] === 1 && bw[(j + 1) * stride + (i + 1)] === 1) ok = 1;
      }
    }
    canEmpty[i - 1] = ok;
  }

  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] !== UNKNOWN) continue;
    const fill = canFill[i] === 1;
    const empty = canEmpty[i] === 1;
    if (fill && !empty) {
      cells[i] = FILLED;
      changedLocal[changed++] = i;
    } else if (empty && !fill) {
      cells[i] = EMPTY;
      changedLocal[changed++] = i;
    } else if (!fill && !empty) {
      return -1;
    }
  }
  return changed;
}

// ---- the grid --------------------------------------------------------------------------

/** Solve one row. Returns the number of cells settled, or -1 on a contradiction. */
function solveRow(y: number): number {
  const n = W;
  const cells = grid.subarray(y * W, y * W + n);
  const clue = rowClue[y]!;
  if (!computeTables(clue, cells, n)) return -1;
  const cnt = deduceLine(cells, clue, n);
  if (cnt < 0) return -1;
  for (let i = 0; i < cnt; i++) {
    const local = changedLocal[i]!;
    const g = y * W + local;
    changedGlobal[changedCount++] = g;
    rowUnknown[y]!--;
    colUnknown[local]!--;
    unknownCount--;
    trail[trailTop++] = g;
  }
  return cnt;
}

/** Solve one column. Returns the number of cells settled, or -1 on a contradiction. */
function solveCol(x: number): number {
  const n = H;
  for (let y = 0; y < n; y++) colBuf[y] = grid[y * W + x]!;
  const clue = colClue[x]!;
  if (!computeTables(clue, colBuf, n)) return -1;
  const cnt = deduceLine(colBuf, clue, n);
  if (cnt < 0) return -1;
  for (let i = 0; i < cnt; i++) {
    const local = changedLocal[i]!;
    changedGlobal[changedCount++] = local * W + x;
    colUnknown[x]!--;
    rowUnknown[local]!--;
    unknownCount--;
    trail[trailTop++] = local * W + x;
  }
  for (let i = 0; i < cnt; i++) {
    const y = changedLocal[i]!;
    grid[y * W + x] = colBuf[y]!;
  }
  return cnt;
}

function pushLine(l: number): void {
  if (inQueue[l] === 0) {
    inQueue[l] = 1;
    queue.push(l);
  }
}

function clearQueue(): void {
  queue = [];
  qHead = 0;
  for (let i = 0; i < H + W; i++) inQueue[i] = 0;
}

/** Apply what every line says, until nothing changes. False when a line has no placement. */
function propagate(): boolean {
  changedCount = 0;
  while (qHead < queue.length) {
    const line = queue[qHead]!;
    qHead++;
    inQueue[line] = 0;
    const isRow = line < H;
    const idx = isRow ? line : line - H;
    const units = isRow ? (rowClue[idx]!.length + 1) * (W + 1) : (colClue[idx]!.length + 1) * (H + 1);
    work += units;
    workTotal += units;
    if (work > workCap || workTotal > workTotalCap) {
      clearQueue();
      return false;
    }
    const before = changedCount;
    const cnt = isRow ? solveRow(idx) : solveCol(idx);
    if (cnt < 0) {
      clearQueue();
      return false;
    }
    for (let i = before; i < changedCount; i++) {
      const g = changedGlobal[i]!;
      const y = (g / W) | 0;
      const x = g - y * W;
      pushLine(y);
      pushLine(H + x);
    }
  }
  queue = [];
  qHead = 0;
  return true;
}

function setCell(idx: number, value: number): void {
  grid[idx] = value;
  const y = (idx / W) | 0;
  const x = idx - y * W;
  rowUnknown[y]!--;
  colUnknown[x]!--;
  unknownCount--;
  trail[trailTop++] = idx;
}

function undoTo(mark: number): void {
  while (trailTop > mark) {
    const g = trail[--trailTop]!;
    grid[g] = UNKNOWN;
    const y = (g / W) | 0;
    const x = g - y * W;
    rowUnknown[y]++;
    colUnknown[x]++;
    unknownCount++;
    pushLine(y);
    pushLine(H + x);
  }
}

/** The unknown cell whose row and column carry the fewest unknown cells, lowest index on a tie. */
function chooseCell(): number {
  let best = -1;
  let bestScore = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      if (grid[idx] !== UNKNOWN) continue;
      const score = rowUnknown[y]! + colUnknown[x]!;
      if (best < 0 || score < bestScore) {
        best = idx;
        bestScore = score;
      }
    }
  }
  return best;
}

/** Check the finished grid against every clue, independently of the solver that built it. */
function verify(): boolean {
  for (let y = 0; y < H; y++) {
    const runs: number[] = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { runs.push(run); run = 0; }
    }
    if (run > 0) runs.push(run);
    const clue = rowClue[y]!;
    if (runs.length !== clue.length) return false;
    for (let i = 0; i < runs.length; i++) if (runs[i] !== clue[i]) return false;
  }
  for (let x = 0; x < W; x++) {
    const runs: number[] = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { runs.push(run); run = 0; }
    }
    if (run > 0) runs.push(run);
    const clue = colClue[x]!;
    if (runs.length !== clue.length) return false;
    for (let i = 0; i < runs.length; i++) if (runs[i] !== clue[i]) return false;
  }
  return true;
}

interface Frame {
  idx: number;
  mark: number;
  /** 0 = filled not yet tried, 1 = filled tried, 2 = both tried. */
  tried: number;
}

/** Branch on one cell until the grid is complete and checked. */
function solveGrid(): boolean {
  clearQueue();
  for (let line = 0; line < H + W; line++) pushLine(line);
  if (!propagate()) return false;
  if (unknownCount === 0) return verify();
  const stack: Frame[] = [];
  for (;;) {
    if (work > workCap || workTotal > workTotalCap) return false;
    const idx = chooseCell();
    if (idx < 0) return false;
    const mark = trailTop;
    const frame: Frame = { idx, mark, tried: 1 };
    stack.push(frame);
    setCell(idx, FILLED);
    const y = (idx / W) | 0;
    const x = idx - y * W;
    pushLine(y);
    pushLine(H + x);
    if (propagate()) {
      if (unknownCount === 0) return verify();
      continue;
    }
    // Filled contradicts, so the cell must be empty.
    undoTo(mark);
    setCell(idx, EMPTY);
    frame.tried = 2;
    pushLine(y);
    pushLine(H + x);
    if (propagate()) {
      if (unknownCount === 0) return verify();
      continue;
    }
    undoTo(mark);
    // This cell is exhausted: go back and try the other value of an earlier cell.
    for (;;) {
      const done = stack.pop()!;
      undoTo(done.mark);
      if (stack.length === 0) return false;
      let parent = stack[stack.length - 1]!;
      while (parent.tried === 2) {
        undoTo(parent.mark);
        stack.pop();
        if (stack.length === 0) return false;
        parent = stack[stack.length - 1]!;
      }
      undoTo(parent.mark);
      parent.tried = 2;
      setCell(parent.idx, EMPTY);
      const py = (parent.idx / W) | 0;
      const px = parent.idx - py * W;
      pushLine(py);
      pushLine(H + px);
      if (propagate()) {
        if (unknownCount === 0) return verify();
        break;
      }
      undoTo(parent.mark);
    }
  }
}

function gridText(): string {
  const out: string[] = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function blankGrid(p: Puzzle): string {
  const out: string[] = [];
  for (let y = 0; y < p.h; y++) out.push('.'.repeat(p.w));
  return out.join('\n') + '\n';
}

function capFor(p: Puzzle): number {
  const m = Math.max(p.w, p.h);
  if (m <= 30) return WORK_SMALL;
  if (m <= 50) return WORK_MED;
  return WORK_LARGE;
}

const INPUT_DIR = process.argv[2] ?? '/input';
const OUTPUT_DIR = process.argv[3] ?? '/output';


const ids = readdirSync(INPUT_DIR).sort();
const puzzles: { id: string; puzzle: Puzzle }[] = [];
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  puzzles.push({ id, puzzle });
}
// The small puzzles first: they are the ones that get solved, and they cost little.
puzzles.sort((a, b) => a.puzzle.w * a.puzzle.h - b.puzzle.w * b.puzzle.h || (a.id < b.id ? -1 : 1));

// Every instance gets a valid grid before the search starts, so a crash cannot cost an answer.
for (const { id, puzzle } of puzzles) {
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), blankGrid(puzzle));
}

workTotal = 0;
workTotalCap = WORK_TOTAL;
for (const { id, puzzle } of puzzles) {
  allocate(puzzle);
  work = 0;
  workCap = capFor(puzzle);
  let ok = false;
  try {
    ok = solveGrid();
  } catch {
    ok = false;
  }
  if (ok && verify()) {
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText());
  }
}

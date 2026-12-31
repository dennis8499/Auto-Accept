import { type ApprovalDetection, detectApproval } from './approvalPrompt';
import { isUnicode16Mark } from './unicodeMarks';

export interface ScreenSnapshot {
  lines: string[];
  complete: boolean;
  frame: number;
  issue?: string;
}

export interface TerminalObservation extends Omit<ScreenSnapshot, 'lines'> {
  detection: ApprovalDetection;
  hasText: boolean;
}

type ParseState = 'text' | 'escape' | 'csi' | 'string' | 'charset';
class Cells {
  private readonly data: Array<string | undefined> = [];
  size = 0;
  lastColumn = -1;

  get(column: number): string | undefined { return this.data[column]; }

  set(column: number, text: string): void {
    if (this.data[column] === undefined) this.size++;
    this.data[column] = text;
    if (column > this.lastColumn) this.lastColumn = column;
  }

  delete(column: number): void {
    if (this.data[column] === undefined) return;
    this.data[column] = undefined;
    this.size--;
    if (column === this.lastColumn) {
      while (this.lastColumn >= 0 && this.data[this.lastColumn] === undefined) this.lastColumn--;
      this.data.length = this.lastColumn + 1;
    }
  }

  *values(): IterableIterator<string> {
    for (let column = 0; column <= this.lastColumn; column++) {
      const text = this.data[column];
      if (text !== undefined) yield text;
    }
  }

  *[Symbol.iterator](): IterableIterator<[number, string]> {
    for (let column = 0; column <= this.lastColumn; column++) {
      const text = this.data[column];
      if (text !== undefined) yield [column, text];
    }
  }
}

type Rows = Map<number, Cells>;
const MAX_ROWS = 512;
const MAX_COLUMNS = 4096;
const MAX_CELLS = 65536;

/** A bounded view of cursor-addressed TUI output, without retaining scrollback. */
export class TerminalScreen {
  private rows: Rows = new Map();
  private row = 0;
  private column = 0;
  private savedCursor = { row: 0, column: 0 };
  private mainScreen?: { rows: Rows; row: number; column: number };
  private state: ParseState = 'text';
  private stringBellTerminates = false;
  private stringEscaped = false;
  private sequence = '';
  private synchronized = false;
  private frame = 0;
  private scrollTop = 0;
  private scrollBottom = MAX_ROWS - 1;
  private issue?: string;
  private disposed = false;

  /** Return whether the chunk ended on a completed synchronized frame. */
  write(chunk: string, onFrame?: () => void): boolean {
    if (this.disposed) return false;
    let offset = 0;
    while (offset < chunk.length) {
      let code = chunk.charCodeAt(offset);
      if (this.state === 'text' && code >= 0x20 && code <= 0x7e) {
        let cells = this.rows.get(this.row);
        do {
          if (this.column >= MAX_COLUMNS) this.issue = '終端單行內容超過解析上限';
          else {
            if (!cells) this.rows.set(this.row, cells = new Cells());
            this.overwriteCell(cells, this.column++, chunk[offset]);
          }
          offset++;
          code = chunk.charCodeAt(offset);
        } while (offset < chunk.length && code >= 0x20 && code <= 0x7e);
        continue;
      }
      const point = chunk.codePointAt(offset)!;
      const char = String.fromCodePoint(point);
      offset += char.length;
      const previousFrame = this.frame;
      this.consume(char);
      if (this.frame !== previousFrame) {
        this.trim();
        onFrame?.();
        if (offset === chunk.length) return true;
        if (this.disposed) return false;
      }
    }
    this.trim();
    return false;
  }

  snapshot(): ScreenSnapshot {
    this.ensureLive();
    return { ...this.status(), lines: this.lines(MAX_ROWS) };
  }

  inspect(): TerminalObservation {
    this.ensureLive();
    const status = this.status();
    if (!status.complete) return { ...status, hasText: false, detection: { state: 'partial', reason: status.issue } };
    let hasText = false;
    for (const cells of this.rows.values()) {
      for (const text of cells.values()) {
        if (text.trim()) { hasText = true; break; }
      }
      if (hasText) break;
    }
    return { ...status, hasText, detection: detectApproval({ ...status, lines: this.lines(128) }) };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rows.clear();
    this.mainScreen = undefined;
  }

  private ensureLive(): void {
    if (this.disposed) throw new Error('Terminal screen is disposed');
  }

  private status(): Omit<ScreenSnapshot, 'lines'> {
    return { complete: this.state === 'text' && !this.synchronized && !this.issue, frame: this.frame, issue: this.issue };
  }

  private lines(maxRows: number): string[] {
    const lastRow = Math.max(-1, ...this.rows.keys());
    const lines: string[] = [];
    for (let row = Math.max(0, lastRow + 1 - maxRows); row <= lastRow; row++) {
      const cells = this.rows.get(row);
      if (!cells?.size) {
        lines.push('');
        continue;
      }
      let line = '';
      for (let column = 0; column <= cells.lastColumn; column++) line += cells.get(column) ?? ' ';
      lines.push(line.trimEnd());
    }
    return lines;
  }

  private consume(char: string): void {
    switch (this.state) {
      case 'escape':
        this.state = 'text';
        if (char === '[') {
          this.sequence = '';
          this.state = 'csi';
        } else if (']PX^_'.includes(char)) {
          this.startString(char === ']');
        } else if ('()*+-.'.includes(char)) {
          this.state = 'charset';
        } else if (char === '7') {
          this.savedCursor = { row: this.row, column: this.column };
        } else if (char === '8') {
          this.row = this.savedCursor.row;
          this.column = this.savedCursor.column;
        } else if (char === 'D' || char === 'E') {
          if (char === 'E') this.column = 0;
          this.lineFeed();
        } else if (char === 'M') {
          if (this.row === this.scrollTop) this.scroll(-1);
          else this.row = Math.max(0, this.row - 1);
        } else if (char === 'c') {
          this.rows.clear();
          this.row = this.column = 0;
          this.mainScreen = undefined;
          this.synchronized = false;
        } else if (char === '\x1b') {
          this.state = 'escape';
        }
        return;
      case 'csi':
        if (char >= '@' && char <= '~') {
          this.applyCsi(char, this.sequence);
          this.sequence = '';
          this.state = 'text';
        } else if (char === '\x1b') {
          this.sequence = '';
          this.state = 'escape';
        } else if (this.sequence.length < 1024) {
          this.sequence += char;
        } else {
          this.issue = 'ANSI 控制序列超過解析上限';
        }
        return;
      case 'string':
        if (char === '\u009c' || (char === '\\' && this.stringEscaped) ||
          (char === '\x07' && this.stringBellTerminates)) this.state = 'text';
        else this.stringEscaped = char === '\x1b';
        return;
      case 'charset':
        this.state = 'text';
        return;
    }

    if (char === '\x1b') this.state = 'escape';
    else if (char === '\u009b') { this.state = 'csi'; this.sequence = ''; }
    else if ('\u0090\u0098\u009d\u009e\u009f'.includes(char)) this.startString(char === '\u009d');
    else if (char === '\r') this.column = 0;
    else if (char === '\n' || char === '\x0b' || char === '\x0c') this.lineFeed();
    else if (char === '\b') this.column = Math.max(0, this.column - 1);
    else if (char === '\t') this.column = Math.min(MAX_COLUMNS - 1, (Math.floor(this.column / 8) + 1) * 8);
    else if (char >= ' ' && char !== '\x7f' && !(char >= '\u0080' && char <= '\u009f')) this.put(char);
  }

  private startString(bellTerminates: boolean): void {
    this.state = 'string';
    this.stringBellTerminates = bellTerminates;
    this.stringEscaped = false;
  }

  private put(char: string): void {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x300 && this.column > 0 && isUnicode16Mark(code)) {
      let cells = this.rows.get(this.row);
      if (!cells) this.rows.set(this.row, cells = new Cells());
      const previous = this.column - 1;
      const leading = cells.get(previous) === '' ? previous - 1 : previous;
      const combined = (cells.get(leading) ?? '') + char;
      if (combined.length > 32) {
        this.issue = '單一文字儲存格超過解析上限';
        return;
      }
      cells.set(leading, combined);
      return;
    }
    const wide = code >= 0x1100 && (
      code <= 0x115f || code === 0x2329 || code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) || code >= 0x1f300
    );
    const width = wide ? 2 : 1;
    if (this.column + width > MAX_COLUMNS) {
      this.issue = '終端單行內容超過解析上限';
      return;
    }
    let cells = this.rows.get(this.row);
    if (!cells) this.rows.set(this.row, cells = new Cells());
    this.overwriteCell(cells, this.column, char);
    if (wide) this.overwriteCell(cells, this.column + 1, '');
    this.column += width;
  }

  private overwriteCell(cells: Cells, column: number, text: string): void {
    const previous = cells.get(column);
    cells.set(column, text);
    if (previous === '') cells.delete(column - 1);
    else if (previous !== undefined && cells.get(column + 1) === '') cells.delete(column + 1);
  }

  private lineFeed(): void {
    if (this.row === this.scrollBottom) this.scroll(1);
    else this.row = Math.min(MAX_ROWS - 1, this.row + 1);
  }

  private scroll(amount: number): void {
    const changed: Rows = new Map();
    for (const [row, cells] of this.rows) {
      if (row < this.scrollTop || row > this.scrollBottom) changed.set(row, cells);
      else if (row - amount >= this.scrollTop && row - amount <= this.scrollBottom) changed.set(row - amount, cells);
    }
    this.rows = changed;
  }

  private applyCsi(final: string, sequence: string): void {
    const privateMode = sequence.startsWith('?');
    const parameters = sequence.replace(/^[?>!]/, '').split(';').map(value => {
      value = value.trim();
      return /^\d+$/.test(value) ? Math.min(Number(value), Number.MAX_SAFE_INTEGER) : 0;
    });
    const count = Math.min(MAX_COLUMNS, parameters[0] || 1);
    if (privateMode && (final === 'h' || final === 'l')) {
      for (const mode of parameters) {
        if (mode === 2026) {
          if (final === 'l' && this.synchronized) this.frame++;
          this.synchronized = final === 'h';
        }
        if ([47, 1047, 1049].includes(mode)) this.alternateScreen(final === 'h');
      }
      return;
    }
    switch (final) {
      case 'H': case 'f':
        this.row = Math.min(MAX_ROWS - 1, Math.max(0, (parameters[0] || 1) - 1));
        this.column = Math.min(MAX_COLUMNS - 1, Math.max(0, (parameters[1] || 1) - 1));
        break;
      case 'A': this.row = Math.max(0, this.row - count); break;
      case 'B': case 'e': this.row = Math.min(MAX_ROWS - 1, this.row + count); break;
      case 'C': case 'a': this.column = Math.min(MAX_COLUMNS - 1, this.column + count); break;
      case 'D': this.column = Math.max(0, this.column - count); break;
      case 'E': this.row = Math.min(MAX_ROWS - 1, this.row + count); this.column = 0; break;
      case 'F': this.row = Math.max(0, this.row - count); this.column = 0; break;
      case 'G': case '`': this.column = Math.min(MAX_COLUMNS - 1, count - 1); break;
      case 'd': this.row = Math.min(MAX_ROWS - 1, count - 1); break;
      case 'J': this.eraseDisplay(parameters[0]); break;
      case 'K': this.eraseLine(parameters[0]); break;
      case 'X': this.eraseCells(this.column, this.column + count - 1); break;
      case 'P': this.shiftCells(-count); break;
      case '@': this.shiftCells(count); break;
      case 'S': this.scroll(count); break;
      case 'T': this.scroll(-count); break;
      case 'L': case 'M': {
        const top = this.scrollTop;
        this.scrollTop = this.row;
        this.scroll(final === 'L' ? -count : count);
        this.scrollTop = top;
        break;
      }
      case 'r':
        this.scrollTop = Math.min(MAX_ROWS - 1, Math.max(0, (parameters[0] || 1) - 1));
        this.scrollBottom = Math.min(MAX_ROWS - 1, Math.max(this.scrollTop, (parameters[1] || MAX_ROWS) - 1));
        this.row = this.column = 0;
        break;
      case 's': this.savedCursor = { row: this.row, column: this.column }; break;
      case 'u': this.row = this.savedCursor.row; this.column = this.savedCursor.column; break;
      // SGR, terminal queries and non-cursor modes have no visible text.
    }
  }

  private alternateScreen(enter: boolean): void {
    if (enter && !this.mainScreen) {
      this.mainScreen = { rows: this.rows, row: this.row, column: this.column };
      this.rows = new Map();
      this.row = this.column = 0;
    } else if (!enter && this.mainScreen) {
      this.rows = this.mainScreen.rows;
      this.row = this.mainScreen.row;
      this.column = this.mainScreen.column;
      this.mainScreen = undefined;
    }
  }

  private eraseDisplay(mode: number): void {
    if (mode === 2) this.rows.clear();
    else if (mode === 0 || mode === 1) {
      for (const row of this.rows.keys()) {
        if (mode === 0 ? row > this.row : row < this.row) this.rows.delete(row);
      }
      this.eraseLine(mode);
    }
  }

  private eraseLine(mode: number): void {
    if (mode === 2) this.rows.delete(this.row);
    else if (mode === 0) this.eraseCells(this.column, MAX_COLUMNS - 1);
    else if (mode === 1) this.eraseCells(0, this.column);
  }

  private eraseCells(from: number, to: number): void {
    const cells = this.rows.get(this.row);
    if (!cells) return;
    if (cells.get(from) === '') from--;
    if (cells.get(to) !== undefined && cells.get(to) !== '' && cells.get(to + 1) === '') to++;
    for (let column = from; column <= to && column <= cells.lastColumn; column++) cells.delete(column);
    if (!cells.size) this.rows.delete(this.row);
  }

  private shiftCells(amount: number): void {
    const cells = this.rows.get(this.row);
    if (!cells) return;
    const shifted = new Cells();
    for (const [column, char] of cells) {
      if (char === '') continue;
      const width = cells.get(column + 1) === '' ? 2 : 1;
      const destination = column < this.column
        ? (column + width <= this.column ? column : -1) : column + amount;
      if (destination < 0 || (column >= this.column && destination < this.column) || destination > MAX_COLUMNS - width) continue;
      shifted.set(destination, char);
      if (width === 2) shifted.set(destination + 1, '');
    }
    this.rows.set(this.row, shifted);
  }

  private trim(): void {
    let total = 0;
    for (const cells of this.rows.values()) total += cells.size;
    if (total <= MAX_CELLS) return;
    for (const row of [...this.rows.keys()].sort((a, b) => a - b)) {
      if (total <= MAX_CELLS) break;
      if (row === this.row) continue;
      total -= this.rows.get(row)?.size ?? 0;
      this.rows.delete(row);
    }
  }
}

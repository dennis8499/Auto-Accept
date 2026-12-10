use crate::text::{self, next_character};
use std::collections::BTreeMap;
use std::mem;
use unicode_general_category::{GeneralCategory, get_general_category};

type Cells = BTreeMap<usize, Cell>;
type Rows = BTreeMap<usize, Cells>;
const MAX_ROWS: usize = 512;
const MAX_COLUMNS: usize = 4096;
const MAX_CELLS: usize = 65536;
const MAX_SEQUENCE: usize = 1024;
const MAX_CELL_UNITS: usize = 32;

enum Cell {
    Text(Vec<u16>),
    Wide(Vec<u16>),
    Continuation,
}

impl Cell {
    fn units(&self) -> &[u16] {
        match self {
            Self::Text(units) | Self::Wide(units) => units,
            Self::Continuation => &[],
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Cursor {
    row: usize,
    column: usize,
}

enum State {
    Text,
    Escape,
    Csi,
    String {
        bell_terminates: bool,
        escaped: bool,
    },
    Charset,
}

pub struct Screen {
    rows: Rows,
    cursor: Cursor,
    saved_cursor: Cursor,
    main_screen: Option<(Rows, Cursor)>,
    state: State,
    sequence: Vec<u16>,
    synchronized: bool,
    pub frame: u64,
    scroll_top: usize,
    scroll_bottom: usize,
    pub issue: Option<&'static str>,
}

impl Default for Screen {
    fn default() -> Self {
        Self {
            rows: Rows::new(),
            cursor: Cursor::default(),
            saved_cursor: Cursor::default(),
            main_screen: None,
            state: State::Text,
            sequence: Vec::new(),
            synchronized: false,
            frame: 0,
            scroll_top: 0,
            scroll_bottom: MAX_ROWS - 1,
            issue: None,
        }
    }
}

impl Screen {
    /// Consume through the next synchronized frame, or to the end of the chunk.
    pub fn advance(&mut self, chunk: &[u16], offset: &mut usize) -> bool {
        let frame = self.frame;
        while *offset < chunk.len() {
            let start = *offset;
            let (character, end) = next_character(chunk, start);
            *offset = end;
            self.consume(character, &chunk[start..end]);
            if self.frame != frame {
                self.trim();
                return true;
            }
        }
        self.trim();
        false
    }

    pub fn complete(&self) -> bool {
        matches!(self.state, State::Text) && !self.synchronized && self.issue.is_none()
    }

    pub fn has_text(&self) -> bool {
        self.rows
            .values()
            .flat_map(Cells::values)
            .any(|cell| cell.units().iter().any(|&unit| !text::is_whitespace(unit)))
    }

    pub fn lines(&self, max_rows: usize) -> Vec<Vec<u16>> {
        let Some((&last_row, _)) = self.rows.last_key_value() else {
            return Vec::new();
        };
        let end = last_row + 1;
        let start = end.saturating_sub(max_rows);
        let mut lines = vec![Vec::new(); end - start];
        for (&row, cells) in self.rows.range(start..) {
            let line = &mut lines[row - start];
            let mut next = 0;
            for (&column, cell) in cells {
                line.extend(std::iter::repeat_n(0x20, column - next));
                line.extend_from_slice(cell.units());
                next = column + 1;
            }
            line.truncate(text::trim_end(line).len());
        }
        lines
    }

    fn consume(&mut self, character: char, units: &[u16]) {
        match self.state {
            State::Escape => self.escape(character),
            State::Csi => {
                if ('@'..='~').contains(&character) {
                    let mut sequence = mem::take(&mut self.sequence);
                    self.apply_csi(character, &sequence);
                    sequence.clear();
                    self.sequence = sequence;
                    self.state = State::Text;
                } else if character == '\u{1b}' {
                    self.sequence.clear();
                    self.state = State::Escape;
                } else if self.sequence.len() < MAX_SEQUENCE {
                    self.sequence.extend_from_slice(units);
                } else {
                    self.issue = Some("ANSI 控制序列超過解析上限");
                }
            }
            State::String {
                bell_terminates,
                escaped,
            } => {
                self.state = match character {
                    '\u{9c}' => State::Text,
                    '\\' if escaped => State::Text,
                    '\u{07}' if bell_terminates => State::Text,
                    _ => State::String {
                        bell_terminates,
                        escaped: character == '\u{1b}',
                    },
                };
            }
            State::Charset => self.state = State::Text,
            State::Text => match character {
                '\u{1b}' => self.state = State::Escape,
                '\u{9b}' => self.start_csi(),
                '\u{90}' | '\u{98}' | '\u{9d}' | '\u{9e}' | '\u{9f}' => {
                    self.start_string(character == '\u{9d}')
                }
                '\r' => self.cursor.column = 0,
                '\n' | '\u{0b}' | '\u{0c}' => self.line_feed(),
                '\u{08}' => self.cursor.column = self.cursor.column.saturating_sub(1),
                '\t' => {
                    self.cursor.column = ((self.cursor.column / 8 + 1) * 8).min(MAX_COLUMNS - 1)
                }
                ' '..='\u{7e}' | '\u{a0}'.. => self.put(character, units),
                _ => {}
            },
        }
    }

    fn start_csi(&mut self) {
        self.sequence.clear();
        self.state = State::Csi;
    }

    fn start_string(&mut self, bell_terminates: bool) {
        self.state = State::String {
            bell_terminates,
            escaped: false,
        };
    }

    fn escape(&mut self, character: char) {
        self.state = State::Text;
        match character {
            '[' => self.start_csi(),
            ']' | 'P' | 'X' | '^' | '_' => self.start_string(character == ']'),
            '(' | ')' | '*' | '+' | '-' | '.' => self.state = State::Charset,
            '7' => self.saved_cursor = self.cursor,
            '8' => self.cursor = self.saved_cursor,
            'D' => self.line_feed(),
            'E' => {
                self.cursor.column = 0;
                self.line_feed();
            }
            'M' if self.cursor.row == self.scroll_top => self.scroll(-1),
            'M' => self.cursor.row = self.cursor.row.saturating_sub(1),
            'c' => {
                self.rows.clear();
                self.cursor = Cursor::default();
                self.main_screen = None;
                self.synchronized = false;
            }
            '\u{1b}' => self.state = State::Escape,
            _ => {}
        }
    }

    fn put(&mut self, character: char, units: &[u16]) {
        let Cursor { row, column } = self.cursor;
        // A combining mark can finish the previous glyph at the column limit.
        if column > 0
            && !character.is_ascii()
            && matches!(
                get_general_category(character),
                GeneralCategory::NonspacingMark
                    | GeneralCategory::SpacingMark
                    | GeneralCategory::EnclosingMark
            )
        {
            let cells = self.rows.entry(row).or_default();
            let previous = column - 1;
            let leading =
                previous - usize::from(matches!(cells.get(&previous), Some(Cell::Continuation)));
            let (Cell::Text(text) | Cell::Wide(text)) = cells
                .entry(leading)
                .or_insert_with(|| Cell::Text(Vec::new()))
            else {
                return;
            };
            if text.len() + units.len() > MAX_CELL_UNITS {
                self.issue = Some("單一文字儲存格超過解析上限");
                return;
            }
            text.extend_from_slice(units);
            return;
        }
        let width = 1 + usize::from(is_wide(character));
        if column + width > MAX_COLUMNS {
            self.issue = Some("終端單行內容超過解析上限");
            return;
        }
        let cells = self.rows.entry(row).or_default();
        if width == 2 {
            overwrite_cell(cells, column, Cell::Wide(units.to_vec()));
            overwrite_cell(cells, column + 1, Cell::Continuation);
        } else {
            overwrite_cell(cells, column, Cell::Text(units.to_vec()));
        }
        self.cursor.column += width;
    }

    fn line_feed(&mut self) {
        if self.cursor.row == self.scroll_bottom {
            self.scroll(1);
        } else {
            self.cursor.row = (self.cursor.row + 1).min(MAX_ROWS - 1);
        }
    }

    fn scroll(&mut self, amount: isize) {
        let region = self.scroll_top..=self.scroll_bottom;
        for (row, cells) in mem::take(&mut self.rows) {
            if !region.contains(&row) {
                self.rows.insert(row, cells);
            } else if let Some(destination) = row
                .checked_add_signed(-amount)
                .filter(|r| region.contains(r))
            {
                self.rows.insert(destination, cells);
            }
        }
    }

    fn apply_csi(&mut self, final_character: char, sequence: &[u16]) {
        let private_mode = sequence.first() == Some(&0x3f);
        let sequence = match sequence {
            [0x3f | 0x3e | 0x21, rest @ ..] => rest,
            _ => sequence,
        };
        let mut parameters = sequence.split(|&unit| unit == 0x3b).map(parameter);
        if private_mode && matches!(final_character, 'h' | 'l') {
            for mode in parameters {
                match mode {
                    2026 => {
                        if final_character == 'l' && self.synchronized {
                            self.frame += 1;
                        }
                        self.synchronized = final_character == 'h';
                    }
                    47 | 1047 | 1049 => self.alternate_screen(final_character == 'h'),
                    _ => {}
                }
            }
            return;
        }
        let first = parameters.next().unwrap_or(0);
        let second = parameters.next().unwrap_or(0);
        let count = first.clamp(1, MAX_COLUMNS);
        match final_character {
            'H' | 'f' => {
                self.cursor.row = first.saturating_sub(1).min(MAX_ROWS - 1);
                self.cursor.column = second.saturating_sub(1).min(MAX_COLUMNS - 1);
            }
            'A' => self.cursor.row = self.cursor.row.saturating_sub(count),
            'B' | 'e' => self.cursor.row = (self.cursor.row + count).min(MAX_ROWS - 1),
            'C' | 'a' => self.cursor.column = (self.cursor.column + count).min(MAX_COLUMNS - 1),
            'D' => self.cursor.column = self.cursor.column.saturating_sub(count),
            'E' => {
                self.cursor.row = (self.cursor.row + count).min(MAX_ROWS - 1);
                self.cursor.column = 0;
            }
            'F' => {
                self.cursor.row = self.cursor.row.saturating_sub(count);
                self.cursor.column = 0;
            }
            'G' | '\x60' => self.cursor.column = (count - 1).min(MAX_COLUMNS - 1),
            'd' => self.cursor.row = first.saturating_sub(1).min(MAX_ROWS - 1),
            'J' => self.erase_display(first),
            'K' => self.erase_line(first),
            'X' => self.erase_cells(self.cursor.column, self.cursor.column + count - 1),
            'P' => self.shift_cells(-(count as isize)),
            '@' => self.shift_cells(count as isize),
            'S' => self.scroll(count as isize),
            'T' => self.scroll(-(count as isize)),
            'L' | 'M' => {
                let top = mem::replace(&mut self.scroll_top, self.cursor.row);
                let amount = if final_character == 'L' {
                    -(count as isize)
                } else {
                    count as isize
                };
                self.scroll(amount);
                self.scroll_top = top;
            }
            'r' => {
                self.scroll_top = first.saturating_sub(1).min(MAX_ROWS - 1);
                let bottom = if second == 0 { MAX_ROWS } else { second };
                self.scroll_bottom = (bottom - 1).clamp(self.scroll_top, MAX_ROWS - 1);
                self.cursor = Cursor::default();
            }
            's' => self.saved_cursor = self.cursor,
            'u' => self.cursor = self.saved_cursor,
            _ => {} // SGR and other non-cursor modes have no visible text.
        }
    }

    fn alternate_screen(&mut self, enter: bool) {
        if enter && self.main_screen.is_none() {
            self.main_screen = Some((mem::take(&mut self.rows), self.cursor));
            self.cursor = Cursor::default();
        } else if !enter {
            if let Some((rows, cursor)) = self.main_screen.take() {
                self.rows = rows;
                self.cursor = cursor;
            }
        }
    }

    fn erase_display(&mut self, mode: usize) {
        match mode {
            2 => self.rows.clear(),
            0 | 1 => {
                let cursor_row = self.cursor.row;
                self.rows.retain(|&row, _| {
                    if mode == 0 {
                        row <= cursor_row
                    } else {
                        row >= cursor_row
                    }
                });
                self.erase_line(mode);
            }
            _ => {}
        }
    }

    fn erase_line(&mut self, mode: usize) {
        match mode {
            0 => self.erase_cells(self.cursor.column, MAX_COLUMNS - 1),
            1 => self.erase_cells(0, self.cursor.column),
            2 => {
                self.rows.remove(&self.cursor.row);
            }
            _ => {}
        }
    }

    fn erase_cells(&mut self, from: usize, to: usize) {
        if let Some(cells) = self.rows.get_mut(&self.cursor.row) {
            let from = from - usize::from(matches!(cells.get(&from), Some(Cell::Continuation)));
            let to = to + usize::from(matches!(cells.get(&to), Some(Cell::Wide(_))));
            cells.retain(|&column, _| column < from || column > to);
            if cells.is_empty() {
                self.rows.remove(&self.cursor.row);
            }
        }
    }

    fn shift_cells(&mut self, amount: isize) {
        if let Some(cells) = self.rows.get_mut(&self.cursor.row) {
            let cursor_column = self.cursor.column;
            for (column, cell) in mem::take(cells) {
                let width = match cell {
                    Cell::Text(_) => 1,
                    Cell::Wide(_) => 2,
                    Cell::Continuation => continue,
                };
                let destination = if column < cursor_column {
                    (column + width <= cursor_column).then_some(column)
                } else {
                    column
                        .checked_add_signed(amount)
                        .filter(|&column| (cursor_column..=MAX_COLUMNS - width).contains(&column))
                };
                if let Some(destination) = destination {
                    cells.insert(destination, cell);
                    if width == 2 {
                        cells.insert(destination + 1, Cell::Continuation);
                    }
                }
            }
        }
    }

    fn trim(&mut self) {
        let mut cell_count: usize = self.rows.values().map(Cells::len).sum();
        if cell_count <= MAX_CELLS {
            return;
        }
        let row = self.cursor.row;
        self.rows.retain(|&index, cells| {
            if cell_count > MAX_CELLS && index != row {
                cell_count -= cells.len();
                false
            } else {
                true
            }
        });
    }
}

fn overwrite_cell(cells: &mut Cells, column: usize, cell: Cell) {
    let companion = match cells.insert(column, cell) {
        Some(Cell::Wide(_)) => column + 1,
        Some(Cell::Continuation) => column - 1,
        _ => return,
    };
    cells.remove(&companion);
}

fn parameter(units: &[u16]) -> usize {
    let mut value = 0usize;
    for &unit in text::trim(units) {
        if !text::is_digit(unit) {
            return 0;
        }
        value = value
            .saturating_mul(10)
            .saturating_add(usize::from(unit - 0x30));
    }
    value
}

fn is_wide(character: char) -> bool {
    matches!(
        u32::from(character),
        0x1100..=0x115f | 0x2329..=0x232a | 0x2e80..=0xa4cf | 0xac00..=0xd7a3
            | 0xf900..=0xfaff | 0xfe10..=0xfe6f | 0xff00..=0xff60 | 0x1f300..
    )
}

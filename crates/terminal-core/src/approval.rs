use crate::text;

const FOOTER: &str = "Press enter to confirm or esc to cancel";
const COMMAND: &str = "Would you like to run the following command";
const EDIT: &str = "Would you like to make the following edits?";
const NETWORK: &str = "Do you want to approve network access to \"";
const INPUT: &str = "Would you like to send input to ";
const PERMISSIONS: &str = "Would you like to grant these permissions?";
pub const MAX_SCAN_ROWS: usize = 128;
const SPACE: u16 = 0x20;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Command,
    Edit,
    Network,
    Input,
    Permissions,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Command => "command",
            Self::Edit => "edit",
            Self::Network => "network",
            Self::Input => "input",
            Self::Permissions => "permissions",
        }
    }

    fn allow_label(self) -> &'static str {
        match self {
            Self::Command | Self::Edit | Self::Input => "Yes, proceed (y)",
            Self::Network => "Yes, just this once (y)",
            Self::Permissions => "Yes, grant these permissions for this turn (y)",
        }
    }
}

pub enum Detection {
    Approval {
        kind: &'static str,
        fingerprint: Vec<u16>,
        content: Vec<u16>,
    },
    Partial {
        reason: Option<&'static str>,
        fingerprint: Option<Vec<u16>>,
    },
    Other(Option<&'static str>),
}

struct Row {
    start: usize,
    end: usize,
    source: usize,
}

struct MenuOption<'a> {
    start: usize,
    source: usize,
    selected: bool,
    number: &'a [u16],
    label: &'a [u16],
}

pub fn detect(lines: &[Vec<u16>]) -> Detection {
    let lines = &lines[lines.len().saturating_sub(MAX_SCAN_ROWS)..];
    let (normalized, rows) = normalize_rows(lines);
    let footer = normalized
        .windows(FOOTER.len())
        .rposition(|units| text::equals(units, FOOTER));
    let prefix = &normalized[..footer.unwrap_or(normalized.len())];
    let header = rows.iter().rev().find_map(|row| {
        let tail = prefix.get(row.start..)?;
        let (kind, length) = match_header(tail)?;
        let end = row.start + length;
        rows.binary_search_by_key(&end, |row| row.end)
            .is_ok()
            .then_some((row, kind))
    });

    let Some(footer) = footer else {
        return match header {
            Some((row, kind)) => Detection::Partial {
                reason: Some("核准確認提示未完整顯示，請放大終端或手動核准"),
                fingerprint: Some(with_kind(kind, &normalized[row.start..])),
            },
            None => Detection::Other(None),
        };
    };
    if row_at(&rows, footer).is_none() || !valid_suffix(&normalized[footer + FOOTER.len()..]) {
        return Detection::Other(None);
    }
    let Some((header, kind)) = header else {
        return Detection::Other(Some("不是已支援的 Codex 操作核准"));
    };

    let block = text::trim(&normalized[header.start..footer]);
    let fingerprint = fingerprint(kind, block);
    let options = menu_options(block, &rows, header.start);
    let first_valid = options.iter().find(|option| {
        text::equals(option.number, "1") && text::equals(option.label, kind.allow_label())
    });
    if let Some(first_valid) = first_valid {
        let has_previous_menu = block
            .windows(FOOTER.len())
            .enumerate()
            .any(|(offset, units)| {
                offset > first_valid.start
                    && text::equals(units, FOOTER)
                    && row_at(&rows, header.start + offset).is_some()
            });
        if has_previous_menu {
            return Detection::Other(Some(
                "目前選單不是已支援的 Codex 操作核准，先前核准畫面僅為歷史",
            ));
        }
    }

    let first = options
        .iter()
        .rfind(|option| text::equals(option.number, "1"));
    let (Some(first), true) = (first, options.iter().any(|option| option.selected)) else {
        return unsupported_format(fingerprint);
    };
    if !text::equals(first.label, kind.allow_label()) {
        return unsupported_format(fingerprint);
    }
    if !options
        .iter()
        .any(|option| option.start > first.start && is_deny(option.label))
    {
        return Detection::Partial {
            reason: Some("核准選項未完整顯示，請放大終端或手動核准"),
            fingerprint: Some(fingerprint),
        };
    }

    let content_lines = &lines[header.source..first.source];
    let content_end = content_lines
        .iter()
        .rposition(|line| !text::trim(line).is_empty())
        .map_or(0, |index| index + 1);
    let content = content_lines[..content_end].join(&0x0a);
    Detection::Approval {
        kind: kind.name(),
        fingerprint,
        content,
    }
}

fn normalize_rows(lines: &[Vec<u16>]) -> (Vec<u16>, Vec<Row>) {
    let mut normalized = Vec::new();
    let mut rows = Vec::new();
    for (source, line) in lines.iter().enumerate() {
        let line = text::trim(line);
        if line.is_empty() {
            continue;
        }
        if !normalized.is_empty() {
            normalized.push(SPACE);
        }
        let start = normalized.len();
        let mut space = false;
        for &unit in line {
            if text::is_whitespace(unit) {
                space = true;
            } else {
                if space {
                    normalized.push(SPACE);
                    space = false;
                }
                normalized.push(unit);
            }
        }
        rows.push(Row {
            start,
            end: normalized.len(),
            source,
        });
    }
    (normalized, rows)
}

fn row_at(rows: &[Row], start: usize) -> Option<&Row> {
    let index = rows.binary_search_by_key(&start, |row| row.start).ok()?;
    Some(&rows[index])
}

fn match_header(units: &[u16]) -> Option<(Kind, usize)> {
    for (header, kind) in [(EDIT, Kind::Edit), (PERMISSIONS, Kind::Permissions)] {
        if text::starts_with(units, header) {
            return Some((kind, header.len()));
        }
    }
    if let Some(tail) = text::strip_prefix(units, COMMAND) {
        let tail = tail.strip_prefix(&[SPACE]).unwrap_or(tail);
        return tail
            .starts_with(&[0x3f])
            .then_some((Kind::Command, units.len() - tail.len() + 1));
    }
    if let Some(tail) = text::strip_prefix(units, NETWORK) {
        let quote = tail.iter().position(|&unit| unit == 0x22)?;
        return (quote > 0 && tail.get(quote + 1) == Some(&0x3f))
            .then_some((Kind::Network, NETWORK.len() + quote + 2));
    }
    let tail = text::strip_prefix(units, INPUT)?;
    if text::starts_with(tail, "the existing terminal?") {
        return Some((Kind::Input, INPUT.len() + "the existing terminal?".len()));
    }
    let id = text::strip_prefix(tail, "terminal ")?;
    let end = id
        .iter()
        .take_while(|&&unit| text::is_word(unit) || unit == 0x2d)
        .count();
    (end > 0 && id.get(end) == Some(&0x3f))
        .then_some((Kind::Input, units.len() - id.len() + end + 1))
}

fn valid_suffix(suffix: &[u16]) -> bool {
    let suffix = text::trim(suffix);
    if suffix.is_empty() {
        return true;
    }
    let Some(thread) = text::strip_prefix(suffix, "or ") else {
        return false;
    };
    let Some(space) = thread.iter().position(|&unit| unit == SPACE) else {
        return false;
    };
    space > 0 && text::equals(&thread[space..], " to open thread")
}

fn with_kind(kind: Kind, units: &[u16]) -> Vec<u16> {
    let mut value: Vec<_> = kind.name().encode_utf16().collect();
    value.push(0x3a);
    value.extend_from_slice(units);
    value
}

fn is_marker(unit: u16) -> bool {
    matches!(unit, 0x203a | 0x276f)
}

fn fingerprint(kind: Kind, block: &[u16]) -> Vec<u16> {
    let mut result = with_kind(kind, &[]);
    let mut index = 0;
    if kind == Kind::Command && block.get(COMMAND.len()) == Some(&SPACE) {
        result.extend_from_slice(&block[..COMMAND.len()]);
        index = COMMAND.len() + 1;
    }
    while let Some(&unit) = block.get(index) {
        if is_marker(unit) {
            let digits = index + 1 + usize::from(block.get(index + 1) == Some(&SPACE));
            let length = block[digits..]
                .iter()
                .take_while(|&&unit| text::is_digit(unit))
                .count();
            if length > 0 && block.get(digits + length) == Some(&0x2e) {
                index = digits;
                continue;
            }
        }
        result.push(unit);
        index += 1;
    }
    result
}

fn menu_options<'a>(block: &'a [u16], rows: &[Row], base: usize) -> Vec<MenuOption<'a>> {
    let mut options = Vec::new();
    let mut label_starts = Vec::new();
    let mut position = 0;
    while position < block.len() {
        let start = position;
        let selected = is_marker(block[start]);
        let number = if selected {
            start + 1 + usize::from(block.get(start + 1) == Some(&SPACE))
        } else {
            start
        };
        position += 1;
        if (number > 0 && text::is_word(block[number - 1]))
            || !block.get(number).is_some_and(|&unit| text::is_digit(unit))
        {
            continue;
        }
        let length = block[number..]
            .iter()
            .take_while(|&&unit| text::is_digit(unit))
            .count();
        let end = number + length;
        if !block[end..].starts_with(&[0x2e, SPACE]) {
            continue;
        }
        // Consume the entire regex match before testing the row boundary.
        position = end + 2;
        if let Some(row) = row_at(rows, base + start) {
            options.push(MenuOption {
                start,
                source: row.source,
                selected,
                number: &block[number..end],
                label: &[],
            });
            label_starts.push(position);
        }
    }
    for (index, start) in label_starts.into_iter().enumerate() {
        let end = options
            .get(index + 1)
            .map_or(block.len(), |option| option.start);
        options[index].label = text::trim(&block[start..end]);
    }
    options
}

fn is_deny(label: &[u16]) -> bool {
    let Some(text) = text::strip_prefix(label, "No, ") else {
        return false;
    };
    [
        "and tell Codex what to do differently ",
        "continue without running it ",
        "continue without permissions ",
    ]
    .iter()
    .filter_map(|prefix| text::strip_prefix(text, prefix))
    .any(|tail| text::equals(tail, "(esc)") || text::equals(tail, "(d)"))
}

fn unsupported_format(fingerprint: Vec<u16>) -> Detection {
    Detection::Partial {
        reason: Some("核准格式或快捷鍵未知，沒有送出輸入"),
        fingerprint: Some(fingerprint),
    }
}

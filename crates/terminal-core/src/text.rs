pub fn is_whitespace(unit: u16) -> bool {
    // ECMAScript's WhiteSpace and LineTerminator sets.
    matches!(
        unit,
        0x0009..=0x000d
            | 0x0020
            | 0x00a0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028..=0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

pub fn trim_end(text: &[u16]) -> &[u16] {
    let end = text
        .iter()
        .rposition(|&unit| !is_whitespace(unit))
        .map_or(0, |index| index + 1);
    &text[..end]
}

pub fn trim(text: &[u16]) -> &[u16] {
    let start = text
        .iter()
        .position(|&unit| !is_whitespace(unit))
        .unwrap_or(text.len());
    trim_end(&text[start..])
}

pub fn starts_with(text: &[u16], ascii: &str) -> bool {
    text.get(..ascii.len())
        .is_some_and(|prefix| prefix.iter().copied().eq(ascii.bytes().map(u16::from)))
}

pub fn equals(text: &[u16], ascii: &str) -> bool {
    text.len() == ascii.len() && starts_with(text, ascii)
}

pub fn strip_prefix<'a>(text: &'a [u16], ascii: &str) -> Option<&'a [u16]> {
    starts_with(text, ascii).then(|| &text[ascii.len()..])
}

pub fn is_digit(unit: u16) -> bool {
    matches!(unit, 0x30..=0x39)
}

pub fn is_word(unit: u16) -> bool {
    matches!(unit, 0x30..=0x39 | 0x41..=0x5a | 0x5f | 0x61..=0x7a)
}

// Match JavaScript's for-of over a string while retaining lone UTF-16 surrogates.
pub fn next_character(text: &[u16], start: usize) -> (char, usize) {
    let first = u32::from(text[start]);
    if (0xd800..=0xdbff).contains(&first) {
        if let Some(&second @ 0xdc00..=0xdfff) = text.get(start + 1) {
            let point = 0x10000 + ((first - 0xd800) << 10) + (u32::from(second) - 0xdc00);
            return (
                char::from_u32(point).expect("valid surrogate pair"),
                start + 2,
            );
        }
    }
    (char::from_u32(first).unwrap_or('\u{fffd}'), start + 1)
}

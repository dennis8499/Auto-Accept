mod approval;
mod screen;
mod text;

use approval::Detection;
use js_sys::{Array, JsString, Object, Reflect, Uint16Array};
use screen::Screen;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
#[derive(Default)]
pub struct TerminalEngine {
    screen: Screen,
    chunk: Box<[u16]>,
    offset: usize,
}

#[wasm_bindgen]
impl TerminalEngine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    #[wasm_bindgen(js_name = beginChunk)]
    pub fn begin_chunk(&mut self, chunk: Box<[u16]>) {
        self.chunk = chunk;
        self.offset = 0;
    }

    /// Report whether a completed frame ended the chunk, or None if no frame completed.
    #[wasm_bindgen(js_name = advanceFrame)]
    pub fn advance_frame(&mut self) -> Option<bool> {
        let completed = self.screen.advance(&self.chunk, &mut self.offset);
        let chunk_ended = self.offset == self.chunk.len();
        if chunk_ended {
            self.chunk = Box::default();
            self.offset = 0;
        }
        completed.then_some(chunk_ended)
    }

    pub fn inspect(&self) -> Result<Object, JsValue> {
        let result = self.status()?;
        let (detection, has_text) = if self.screen.complete() {
            let lines = self.screen.lines(approval::MAX_SCAN_ROWS);
            (approval::detect(&lines), self.screen.has_text())
        } else {
            (
                Detection::Partial {
                    reason: self.screen.issue,
                    fingerprint: None,
                },
                false,
            )
        };
        set(&result, "hasText", has_text)?;
        set(&result, "detection", detection_value(detection)?)?;
        Ok(result)
    }

    pub fn snapshot(&self) -> Result<Object, JsValue> {
        let result = self.status()?;
        let lines = Array::new();
        for line in self.screen.lines(usize::MAX) {
            lines.push(&js_text(&line));
        }
        set(&result, "lines", lines)?;
        Ok(result)
    }

    fn status(&self) -> Result<Object, JsValue> {
        let result = Object::new();
        set(&result, "complete", self.screen.complete())?;
        set(&result, "frame", self.screen.frame as f64)?;
        set(
            &result,
            "issue",
            self.screen
                .issue
                .map_or(JsValue::UNDEFINED, JsValue::from_str),
        )?;
        Ok(result)
    }
}

#[wasm_bindgen(js_name = detectApproval)]
pub fn detect_approval(
    lines: Array,
    complete: bool,
    issue: Option<JsString>,
) -> Result<Object, JsValue> {
    if !complete {
        let result = Object::new();
        set(&result, "state", "partial")?;
        set(
            &result,
            "reason",
            issue.map_or(JsValue::UNDEFINED, JsValue::from),
        )?;
        return Ok(result);
    }
    let count = lines.length();
    let lines: Vec<_> = (count.saturating_sub(approval::MAX_SCAN_ROWS as u32)..count)
        .map(|index| lines.get(index).unchecked_into::<Uint16Array>().to_vec())
        .collect();
    detection_value(approval::detect(&lines))
}

fn detection_value(detection: Detection) -> Result<Object, JsValue> {
    let result = Object::new();
    match detection {
        Detection::Approval {
            kind,
            fingerprint,
            content,
        } => {
            let prompt = Object::new();
            set(&prompt, "kind", kind)?;
            set(&prompt, "fingerprint", js_text(&fingerprint))?;
            set(&prompt, "content", js_text(&content))?;
            set(&result, "state", "approval")?;
            set(&result, "prompt", prompt)?;
        }
        Detection::Partial {
            reason,
            fingerprint,
        } => {
            set(&result, "state", "partial")?;
            set(
                &result,
                "reason",
                reason.map_or(JsValue::UNDEFINED, JsValue::from_str),
            )?;
            if let Some(fingerprint) = fingerprint {
                set(&result, "fingerprint", js_text(&fingerprint))?;
            }
        }
        Detection::Other(reason) => {
            set(&result, "state", "other")?;
            if let Some(reason) = reason {
                set(&result, "reason", reason)?;
            }
        }
    }
    Ok(result)
}

fn js_text(units: &[u16]) -> JsString {
    // Limit the argument count of each JavaScript String.fromCharCode call.
    units
        .chunks(8192)
        .map(JsString::from_char_code)
        .reduce(|text, piece| text.concat(&piece))
        .unwrap_or_else(|| JsString::from(""))
}

fn set(object: &Object, key: &str, value: impl Into<JsValue>) -> Result<(), JsValue> {
    Reflect::set(object, &JsValue::from_str(key), &value.into()).map(|_| ())
}

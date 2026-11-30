//! JS bindings for `js/`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use wasm_bindgen::prelude::*;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;
pub mod utf16;

/// `render`.
fn render_inner(md: String) -> Result<String, String> {
    let md = crate::js::from_json(&md)?;
    let out = port::render(md)?;
    crate::js::to_json(&out)
}

#[wasm_bindgen(js_name = "render")]
pub fn render(md: String) -> Result<String, JsError> {
    render_inner(md).map_err(|e| JsError::new(&e))
}

/// `html2md`.
fn html2md_inner(html: String) -> Result<String, String> {
    let html = crate::js::from_json(&html)?;
    let out = port::html2md(html)?;
    crate::js::to_json(&out)
}

#[wasm_bindgen(js_name = "html2md")]
pub fn html2md(html: String) -> Result<String, JsError> {
    html2md_inner(html).map_err(|e| JsError::new(&e))
}

/// `esc`.
fn esc_inner(s: String) -> Result<String, String> {
    let s = crate::js::from_json(&s)?;
    let out = port::esc(s)?;
    crate::js::to_json(&out)
}

#[wasm_bindgen(js_name = "esc")]
pub fn esc(s: String) -> Result<String, JsError> {
    esc_inner(s).map_err(|e| JsError::new(&e))
}

/// `parse`.
fn parse_inner(text: String, file_name: String) -> Result<String, String> {
    let text = crate::js::from_json(&text)?;
    let file_name = crate::js::from_json(&file_name)?;
    let out = port::parse(text, file_name)?;
    crate::js::to_json(&out)
}

#[wasm_bindgen(js_name = "parse")]
pub fn parse(text: String, file_name: String) -> Result<String, JsError> {
    parse_inner(text, file_name).map_err(|e| JsError::new(&e))
}

// ---- the binary wire ------------------------------------------------------------------------

thread_local! {
    static WIRE_IN: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    static WIRE_OUT: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// This module's memory, where `index.cjs` reads and writes the wire buffers.
#[wasm_bindgen(js_name = "rustAnythingWireMemory")]
pub fn rust_anything_wire_memory() -> JsValue {
    wasm_bindgen::memory()
}

/// The address of an argument buffer of `len` bytes.
#[wasm_bindgen(js_name = "rustAnythingWireIn")]
pub fn rust_anything_wire_in(len: u32) -> u32 {
    WIRE_IN.with(|b| {
        let mut b = b.borrow_mut();
        b.resize(len as usize, 0);
        b.as_mut_ptr() as usize as u32
    })
}

/// The address of the last result.
#[wasm_bindgen(js_name = "rustAnythingWireOut")]
pub fn rust_anything_wire_out() -> u32 {
    WIRE_OUT.with(|b| b.borrow().as_ptr() as usize as u32)
}

/// Reads `len` argument bytes, runs `f`, and keeps its result for `rustAnythingWireOut`.
fn wire_io(
    len: u32,
    f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>,
) -> Result<u32, JsError> {
    let input = WIRE_IN.with(|b| std::mem::take(&mut *b.borrow_mut()));
    let mut w = wire::Writer::default();
    let result = f(
        &mut wire::Reader::new(&input[..(len as usize).min(input.len())]),
        &mut w,
    );
    WIRE_IN.with(|b| *b.borrow_mut() = input);
    match result {
        // A result of another shape than the TS type: JS runs the call through JSON.
        Err(e) if e.starts_with(wire::MISMATCH) => return Ok(u32::MAX),
        other => other.map_err(|e| JsError::new(&e))?,
    }
    let n = w.0.len();
    WIRE_OUT.with(|b| *b.borrow_mut() = w.0);
    Ok(u32::try_from(n).unwrap_or(u32::MAX))
}

static S_RENDER_0: wire::Schema = wire::Schema::Dyn;
static S_RENDER_OUT: wire::Schema = wire::Schema::Dyn;

/// `render` over the binary wire.
#[wasm_bindgen(js_name = "renderWire")]
pub fn render_wire(len: u32) -> Result<u32, JsError> {
    wire_io(len, |r, w| {
        let md: serde_json::Value = wire::read_value(r, &S_RENDER_0)?;
        let out = &port::render(md)?;
        wire::write_value(w, out, &S_RENDER_OUT)?;
        Ok(())
    })
}

static S_HTML2MD_0: wire::Schema = wire::Schema::Dyn;
static S_HTML2MD_OUT: wire::Schema = wire::Schema::Dyn;

/// `html2md` over the binary wire.
#[wasm_bindgen(js_name = "html2mdWire")]
pub fn html2md_wire(len: u32) -> Result<u32, JsError> {
    wire_io(len, |r, w| {
        let html: serde_json::Value = wire::read_value(r, &S_HTML2MD_0)?;
        let out = &port::html2md(html)?;
        wire::write_value(w, out, &S_HTML2MD_OUT)?;
        Ok(())
    })
}

static S_ESC_0: wire::Schema = wire::Schema::Dyn;
static S_ESC_OUT: wire::Schema = wire::Schema::Dyn;

/// `esc` over the binary wire.
#[wasm_bindgen(js_name = "escWire")]
pub fn esc_wire(len: u32) -> Result<u32, JsError> {
    wire_io(len, |r, w| {
        let s: serde_json::Value = wire::read_value(r, &S_ESC_0)?;
        let out = &port::esc(s)?;
        wire::write_value(w, out, &S_ESC_OUT)?;
        Ok(())
    })
}

static S_PARSE_0: wire::Schema = wire::Schema::Dyn;
static S_PARSE_1: wire::Schema = wire::Schema::Dyn;
static S_PARSE_OUT: wire::Schema = wire::Schema::Dyn;

/// `parse` over the binary wire.
#[wasm_bindgen(js_name = "parseWire")]
pub fn parse_wire(len: u32) -> Result<u32, JsError> {
    wire_io(len, |r, w| {
        let text: serde_json::Value = wire::read_value(r, &S_PARSE_0)?;
        let file_name: serde_json::Value = wire::read_value(r, &S_PARSE_1)?;
        let out = &port::parse(text, file_name)?;
        wire::write_value(w, out, &S_PARSE_OUT)?;
        Ok(())
    })
}

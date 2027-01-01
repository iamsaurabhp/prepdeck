mod dashboard;
mod icons;
mod shell;
use wasm_bindgen::prelude::*;

// A set fits in a u32. Reject repeated letters and invalid option IDs.
fn choices(text: &str) -> Option<u32> {
    let mut bits = 0;
    for letter in text.bytes() {
        if !letter.is_ascii_uppercase() {
            return None;
        }
        let bit = 1 << (letter - b'A');
        if bits & bit != 0 {
            return None;
        }
        bits |= bit;
    }
    (bits != 0).then_some(bits)
}
#[wasm_bindgen]
pub fn correct(key: &str, picked: &str) -> bool {
    choices(key).is_some_and(|a| choices(picked) == Some(a))
}

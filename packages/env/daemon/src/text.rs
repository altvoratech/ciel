//! Return a bounded preview and exact counts in one pass, preserving a leading BOM like Node's Buffer.
use crate::decode::{decode_into, range_decoder};
use crate::{Control, Failure, SCAN_CHUNK, field, frame, fs, number};
use memchr::{memchr, memchr_iter};
use serde_json::{Value, json};
use std::io::Read;
use std::sync::atomic::Ordering;

pub fn read(request: &Value, control: &Control) -> Result<(Value, Vec<u8>), Failure> {
    let path = field(request, "path")?;
    let start = number(request, "startLine")?;
    let end = request["endLine"].as_u64().unwrap_or(u64::MAX);
    if end < start || (!request["endLine"].is_null() && !request["endLine"].is_u64()) {
        return Err(Failure::new("EINVAL", "Invalid line range"));
    }
    let cap = number(request, "length")?.min(frame::MAX_PAYLOAD as u64) as usize;
    let (file, info) = fs::open_reader(path, false)?;
    // A growing file stops at its original size; procfs reports zero even when readable.
    let mut reader = file.take(info["size"].as_u64().filter(|n| *n > 0).unwrap_or(u64::MAX));
    let mut buffer = vec![0; SCAN_CHUNK];
    let mut decoder = range_decoder();
    let mut head = Vec::new();
    let mut line = 0;
    let mut bytes = 0_u64;
    let mut first = None;
    let mut trailing_lf = false;
    loop {
        if control.aborted.load(Ordering::SeqCst) {
            return Err(Failure::new("aborted", "aborted"));
        }
        let n = reader
            .read(&mut buffer)
            .map_err(|e| Failure::io(&e, "read", path))?;
        let text = decode_into(&mut decoder, &buffer[..n], n == 0);
        let chunk = text.as_bytes();
        let base = line;
        line += memchr_iter(b'\n', chunk).count() as u64;
        if end > start && line >= start && base < end {
            // Only locate individual newlines in the chunks containing the range boundaries.
            let newline = |at: u64| {
                memchr_iter(b'\n', chunk)
                    .nth((at - base - 1) as usize)
                    .unwrap()
            };
            let from = if base < start { newline(start) + 1 } else { 0 };
            let to = if line >= end {
                newline(end)
            } else {
                chunk.len()
            };
            let selected = &chunk[from..to];
            if first.is_none() {
                first = memchr(b'\n', selected).map(|pos| bytes + pos as u64);
            }
            if !selected.is_empty() {
                trailing_lf = selected.ends_with(b"\n");
                bytes += selected.len() as u64;
                head.extend_from_slice(&selected[..selected.len().min(cap - head.len())]);
            }
        }
        if n == 0 {
            break;
        }
    }
    let lines = (line + 1).min(end).saturating_sub(start);
    Ok((
        json!({
            "totalFileLines": line + 1, "totalBytes": bytes,
            "totalLines": if bytes == 0 { 0 } else { lines - u64::from(trailing_lf) },
            "firstLineBytes": first.unwrap_or(bytes)
        }),
        head,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_payload_counts_full_range_and_honors_cancellation() {
        let dir = fs::mkdtemp(&std::env::temp_dir().join("text-").to_string_lossy()).unwrap();
        let dir = std::path::Path::new(dir["path"].as_str().unwrap());
        let path = dir.join("input");
        let data = format!(
            "{}\né\n{}\n\nend",
            "a".repeat(SCAN_CHUNK - 1),
            "x".repeat(SCAN_CHUNK)
        );
        std::fs::write(&path, data).unwrap();
        let request = json!({"path": path, "startLine": 1, "endLine": 4, "length": 3});
        let control = Control::default();
        let (counts, head) = read(&request, &control).unwrap();
        assert_eq!(head, "é\n".as_bytes());
        assert_eq!(
            counts,
            json!({"totalFileLines": 5, "totalBytes": SCAN_CHUNK+4, "totalLines": 2, "firstLineBytes": 2})
        );
        control.cancel(false);
        assert_eq!(read(&request, &control).unwrap_err().code, "aborted");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

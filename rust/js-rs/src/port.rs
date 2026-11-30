//! The Rust port of `js/md.js`: Markdown ⇄ HTML rendering for article pages.
//!
//! The JS source runs string exploration with regular expressions; the port keeps the same
//! leftmost-first, non-overlapping semantics and the same replacement order, because the output
//! is HTML that users see. Bit-for-bit equality with the original is enforced by `rust-anything diff`.

#![forbid(unsafe_code)]

use serde_json::{Map, Value, json};
use std::sync::LazyLock;

macro_rules! re {
    ($name:ident, $pat:expr) => {
        static $name: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new($pat).expect("bad regex"));
    };
}

// ---------- small helpers ----------

fn as_str(v: &Value, what: &str) -> Result<String, String> {
    let _ = what;
    Ok(js_to_string(v))
}

/// `String(x)` for the value shapes the recorder can send across the JSON bridge.
fn js_to_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => s.clone(),
        Value::Number(n) => js_number_string(n),
        Value::Array(items) => items
            .iter()
            .map(|x| match x {
                Value::Null => String::new(),
                other => js_to_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(o) => {
            if let Some(x) = o.get("$undefined") {
                let _ = x;
                return "undefined".to_string();
            }
            if let Some(x) = o.get("$num").and_then(Value::as_str) {
                return x.to_string();
            }
            "[object Object]".to_string()
        }
    }
}

fn js_number_string(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    if let Some(u) = n.as_u64() {
        return u.to_string();
    }
    let x = n.as_f64().unwrap_or(f64::NAN);
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        };
    }
    if x == 0.0 {
        return "0".to_string();
    }
    if x.fract() == 0.0 && x.abs() < 1e21 {
        return format!("{}", x as i128);
    }
    let s = format!("{x}");
    // JS prints exponents as `1e+21`, Rust as `1e21`.
    match s.split_once('e') {
        Some((m, e)) if !e.starts_with('-') && !e.starts_with('+') => format!("{m}e+{e}"),
        _ => s,
    }
}

/// `String(x || '')`: falsy values (null, false, 0, "", NaN) become empty.
fn js_falsy_to_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(false) => String::new(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f == 0.0 || f.is_nan() {
                String::new()
            } else {
                js_number_string(n)
            }
        }
        Value::String(s) => s.clone(),
        other => js_to_string(other),
    }
}

/// `String.prototype.trim()` also strips the BOM; Rust's `trim` does not.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

fn esc_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + s.len() / 8);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

// ---------- inline ----------

re!(RE_CODE, r"`([^`]+)`");
re!(RE_IMG, r"!\[([^\]]*)\]\(([^)\s]+)\)");
re!(RE_LINK, r"\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)");
re!(RE_BOLD, r"\*\*([^*]+)\*\*");
re!(RE_EM, r"\*([^*\s][^*]*)\*");
re!(RE_DEL, r"~~([^~]+)~~");
re!(RE_HOLD, r"\x01(\d+)\x01");

fn safe_url(u: &str) -> Option<String> {
    let t = js_trim(u).to_string();
    let http = t.starts_with("http://") || t.starts_with("https://");
    if http && !t.is_empty() && !t.chars().any(char::is_whitespace) {
        return Some(t);
    }
    if t.starts_with('/') && !t.starts_with("//") && !t.chars().any(char::is_whitespace) {
        return Some(t);
    }
    None
}

fn inline(raw: &str) -> String {
    let mut keep: Vec<String> = Vec::new();
    let mut s = esc_str(raw);

    // code spans
    {
        let mut idx = 0usize;
        let mut holds: Vec<String> = Vec::new();
        let replaced = RE_CODE
            .replace_all(&s, |c: &regex::Captures| {
                let html = format!("<code>{}</code>", &c[1]);
                holds.push(html);
                let at = keep.len() + holds.len() - 1;
                format!("\u{1}{at}\u{1}")
            })
            .into_owned();
        let _ = idx;
        keep.append(&mut holds);
        idx = 0;
        let _ = idx;
        s = replaced;
    }
    // images
    {
        let mut holds: Vec<String> = Vec::new();
        s = RE_IMG
            .replace_all(&s, |c: &regex::Captures| {
                let alt = &c[1];
                let url = &c[2];
                match safe_url(url) {
                    Some(u) => {
                        let a = if alt.is_empty() { "配图" } else { alt };
                        holds.push(format!(
                            "<img src=\"{u}\" alt=\"{a}\" loading=\"lazy\" decoding=\"async\">"
                        ));
                        let at = keep.len() + holds.len() - 1;
                        format!("\u{1}{at}\u{1}")
                    }
                    None => {
                        holds.push(alt.to_string());
                        let at = keep.len() + holds.len() - 1;
                        format!("\u{1}{at}\u{1}")
                    }
                }
            })
            .into_owned();
        keep.append(&mut holds);
    }
    // links
    {
        let mut holds: Vec<String> = Vec::new();
        s = RE_LINK
            .replace_all(&s, |c: &regex::Captures| {
                let text = &c[1];
                let url = &c[2];
                match safe_url(url) {
                    Some(u) => {
                        holds.push(format!(
                            "<a href=\"{u}\" target=\"_blank\" rel=\"nofollow noopener\">{text}</a>"
                        ));
                        let at = keep.len() + holds.len() - 1;
                        format!("\u{1}{at}\u{1}")
                    }
                    None => text.to_string(),
                }
            })
            .into_owned();
        keep.append(&mut holds);
    }
    s = RE_BOLD.replace_all(&s, "<strong>$1</strong>").into_owned();
    s = RE_EM.replace_all(&s, "<em>$1</em>").into_owned();
    s = RE_DEL.replace_all(&s, "<del>$1</del>").into_owned();

    for _ in 0..5 {
        if !RE_HOLD.is_match(&s) {
            break;
        }
        let store = keep.clone();
        s = RE_HOLD
            .replace_all(&s, |c: &regex::Captures| {
                let i: usize = c[1].parse().unwrap_or(0);
                store.get(i).cloned().unwrap_or_default()
            })
            .into_owned();
    }
    s
}

// ---------- tables ----------

re!(RE_SEP, r"^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$");

fn split_row(line: &str) -> Vec<String> {
    let mut t = js_trim(line).to_string();
    if t.starts_with('|') {
        t = t.chars().skip(1).collect();
    }
    if t.ends_with('|') {
        t = t.chars().take(t.chars().count() - 1).collect();
    }
    let chars: Vec<char> = t.chars().collect();
    let mut cells: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut in_code = false;
    for (i, ch) in chars.iter().enumerate() {
        if *ch == '`' {
            in_code = !in_code;
        }
        if *ch == '|' && !in_code && (i == 0 || chars[i - 1] != '\\') {
            cells.push(buf.clone());
            buf.clear();
            continue;
        }
        buf.push(*ch);
    }
    cells.push(buf);
    cells
        .iter()
        .map(|c| js_trim(c).replace("\\|", "|"))
        .collect()
}

fn is_table_start(lines: &[String], i: usize) -> bool {
    if i + 1 >= lines.len() {
        return false;
    }
    if !lines[i].contains('|') {
        return false;
    }
    if !RE_SEP.is_match(&lines[i + 1]) {
        return false;
    }
    split_row(&lines[i]).len() == split_row(&lines[i + 1]).len()
}

fn align_of(cell: &str) -> &'static str {
    let t = js_trim(cell);
    let l = t.starts_with(':');
    let r = t.ends_with(':');
    if l && r {
        "center"
    } else if r {
        "right"
    } else if l {
        "left"
    } else {
        ""
    }
}

fn render_table(rows: &[Vec<String>], aligns: &[&'static str]) -> String {
    let cell = |tag: &str, text: &str, idx: usize| -> String {
        let a = aligns.get(idx).copied().unwrap_or("");
        let attr = if a.is_empty() {
            String::new()
        } else {
            format!(" style=\"text-align:{a}\"")
        };
        format!("<{tag}{attr}>{}</{tag}>", inline(text))
    };
    let head: String = rows
        .first()
        .map(|r| {
            r.iter()
                .enumerate()
                .map(|(i, c)| cell("th", c, i))
                .collect::<String>()
        })
        .unwrap_or_default();
    let body: String = rows
        .iter()
        .skip(1)
        .map(|r| {
            let tds: String = r
                .iter()
                .enumerate()
                .map(|(i, c)| cell("td", c, i))
                .collect();
            format!("<tr>{tds}</tr>")
        })
        .collect();
    format!(
        "<div class=\"md-table\"><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>"
    )
}

// ---------- html2md ----------

re!(RE_COMMENT, r"(?s)<!--.*?-->");
re!(RE_CODE_TAG, r"(?is)<code\b[^>]*>(.*?)</code>");
re!(RE_PRE_TAG, r"(?is)<pre\b[^>]*>(.*?)</pre>");
re!(
    RE_A_TAG,
    r#"(?is)<a\b[^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>"#
);
re!(RE_IMG_TAG, r"(?is)<img\b[^>]*>");
re!(RE_IMG_SRC, r#"(?is)src=["']([^"']+)["']"#);
re!(RE_IMG_ALT, r#"(?is)alt=["']([^"']*)["']"#);
re!(RE_SUMMARY, r"(?is)<summary\b[^>]*>(.*?)</summary>");
re!(RE_LI, r"(?is)<li\b[^>]*>");
re!(RE_BR, r"(?is)<br\s*/?>");
re!(RE_HR, r"(?is)<hr\s*/?>");
re!(
    RE_BLOCK_END,
    r"(?is)</(p|div|section|article|details|summary|ul|ol|blockquote|figure)>"
);
re!(RE_ANY_TAG, r"(?s)<[^>]+>");
re!(RE_MANY_NL, r"\n{3,}");
re!(
    RE_HTML_STRONG,
    r"(?is)<(strong|b)\b[^>]*>(.*?)</(strong|b)>"
);

/// Finds `<open ...> ... </close>` blocks (non-greedy), calling `f` on the inner text.
fn replace_tag_blocks(
    s: &str,
    open_tags: &[&str],
    close_tag: &str,
    mut f: impl FnMut(&str) -> String,
) -> String {
    let lower = s.to_lowercase();
    let bytes = s.as_bytes();
    let lb = lower.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut at = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if lb[i] == b'<' {
            // does an opening tag of the wanted set start here?
            let mut opened: Option<usize> = None;
            for t in open_tags {
                let name = t.as_bytes();
                if lb.len() >= i + 1 + name.len() && &lb[i + 1..i + 1 + name.len()] == name {
                    let after = lb.get(i + 1 + name.len()).copied();
                    let boundary = match after {
                        Some(c) => !(c as char).is_ascii_alphanumeric() && c != b'-',
                        None => true,
                    };
                    if boundary {
                        opened = Some(name.len());
                        break;
                    }
                }
            }
            if let Some(nlen) = opened {
                // end of open tag
                if let Some(gt) = lb[i..].iter().position(|&b| b == b'>') {
                    let inner_start = i + gt + 1;
                    // find the matching closing tag (first occurrence, case-insensitive)
                    let close = format!("</{}", close_tag);
                    let mut search = inner_start;
                    let mut found: Option<(usize, usize)> = None;
                    while search < lb.len() {
                        match find_sub(lb, search, close.as_bytes()) {
                            Some(pos) => {
                                // find its '>'
                                let end_tag_open = pos;
                                if let Some(gt2) = lb[pos..].iter().position(|&b| b == b'>') {
                                    let inner_end = end_tag_open;
                                    if inner_end >= inner_start {
                                        found = Some((inner_start, inner_end));
                                        // resume after the closing tag
                                        let resume = end_tag_open + gt2 + 1;
                                        out.push_str(&s[at..i]);
                                        let inner = &s[inner_start..inner_end];
                                        out.push_str(&f(inner));
                                        at = resume;
                                        i = resume;
                                        break;
                                    }
                                }
                                search = pos + 1;
                            }
                            None => break,
                        }
                    }
                    if found.is_some() {
                        continue;
                    }
                    let _ = nlen;
                }
            }
        }
        i += 1;
    }
    out.push_str(&s[at..]);
    out
}

fn find_sub(hay: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || from >= hay.len() {
        return None;
    }
    let mut i = from;
    while i + needle.len() <= hay.len() {
        if &hay[i..i + needle.len()] == needle {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn table_to_md(tb: &str) -> String {
    let lower = tb.to_lowercase();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut at = 0usize;
    while let Some(open) = find_sub(lower.as_bytes(), at, b"<tr") {
        let open_end = match lower.as_bytes()[open..].iter().position(|&b| b == b'>') {
            Some(p) => open + p + 1,
            None => break,
        };
        let close = match find_sub(lower.as_bytes(), open_end, b"</tr>") {
            Some(p) => p,
            None => break,
        };
        let inner = &tb[open_end..close];
        let inner_lower = inner.to_lowercase();
        let mut cells: Vec<String> = Vec::new();
        let mut jat = 0usize;
        while let Some(copen) = find_tag_open(&inner_lower, jat, &["td", "th"]) {
            let cend = match inner_lower.as_bytes()[copen.1..]
                .iter()
                .position(|&b| b == b'>')
            {
                Some(p) => copen.1 + p + 1,
                None => break,
            };
            let tag = copen.0;
            let close_tag = format!("</{tag}>");
            let cclose = match find_sub(inner_lower.as_bytes(), cend, close_tag.as_bytes()) {
                Some(p) => p,
                None => break,
            };
            let raw = &inner[cend..cclose];
            let no_tags = RE_ANY_TAG.replace_all(raw, " ");
            let squeezed: String = {
                let mut s = String::new();
                let mut prev_space = false;
                for c in no_tags.chars() {
                    if c.is_whitespace() {
                        if !prev_space {
                            s.push(' ');
                        }
                        prev_space = true;
                    } else {
                        s.push(c);
                        prev_space = false;
                    }
                }
                s
            };
            cells.push(js_trim(&squeezed).to_string());
            jat = cclose + close_tag.len();
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
        at = close + 5;
    }
    if rows.is_empty() {
        return String::new();
    }
    let head = format!("| {} |", rows[0].join(" | "));
    let sep = format!(
        "|{}|",
        rows[0]
            .iter()
            .map(|_| " --- ")
            .collect::<Vec<_>>()
            .join("|")
    );
    let mut lines = vec![head, sep];
    for r in rows.iter().skip(1) {
        lines.push(format!("| {} |", r.join(" | ")));
    }
    format!("\n\n{}\n\n", lines.join("\n"))
}

/// Finds `<tag` at or after `from`, returning (tag name lowercase, index of '<').
fn find_tag_open(hay: &str, from: usize, names: &[&str]) -> Option<(String, usize)> {
    let b = hay.as_bytes();
    let mut i = from;
    while i < b.len() {
        if b[i] == b'<' {
            for n in names {
                let nb = n.as_bytes();
                if b.len() >= i + 1 + nb.len() && &b[i + 1..i + 1 + nb.len()] == nb {
                    let after = b.get(i + 1 + nb.len()).copied();
                    let ok = match after {
                        Some(c) => !(c as char).is_ascii_alphanumeric() && c != b'-',
                        None => false,
                    };
                    if ok {
                        return Some(((*n).to_string(), i));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn html2md_str(input: &str) -> String {
    let mut t = input.to_string();
    if !t.contains('<') {
        return t;
    }
    t = RE_COMMENT.replace_all(&t, "").into_owned();
    // script / style blocks, including their content
    t = replace_tag_blocks(&t, &["script"], "script", |_| String::new());
    t = replace_tag_blocks(&t, &["style"], "style", |_| String::new());
    // tables
    t = replace_tag_blocks(&t, &["table"], "table", table_to_md);
    // headings h1..h6
    for lv in 1..=6usize {
        let re = regex::Regex::new(&format!(r"(?is)<h{lv}\b[^>]*>(.*?)</h{lv}>")).expect("h regex");
        let hashes: String = std::iter::repeat_n('#', lv).collect();
        let hashes2 = hashes.clone();
        t = re
            .replace_all(&t, move |c: &regex::Captures| {
                let text = RE_ANY_TAG.replace_all(&c[1], "");
                format!("\n\n{hashes2} {}\n\n", js_trim(&text))
            })
            .into_owned();
    }
    t = RE_HTML_STRONG.replace_all(&t, "**$2**").into_owned();
    re!(RE_EM_TAG, r"(?is)<(em|i)\b[^>]*>(.*?)</(em|i)>");
    t = RE_EM_TAG.replace_all(&t, "*$2*").into_owned();
    re!(RE_DEL_TAG, r"(?is)<(del|s)\b[^>]*>(.*?)</(del|s)>");
    t = RE_DEL_TAG.replace_all(&t, "~~$2~~").into_owned();
    t = RE_CODE_TAG
        .replace_all(&t, |c: &regex::Captures| {
            format!("`{}`", RE_ANY_TAG.replace_all(&c[1], ""))
        })
        .into_owned();
    t = RE_PRE_TAG
        .replace_all(&t, |c: &regex::Captures| {
            format!("\n\n```\n{}\n```\n\n", RE_ANY_TAG.replace_all(&c[1], ""))
        })
        .into_owned();
    t = RE_A_TAG
        .replace_all(&t, |c: &regex::Captures| {
            let href = c[1].to_string();
            let label = js_trim(&RE_ANY_TAG.replace_all(&c[2], "")).to_string();
            if label.is_empty() {
                href
            } else {
                format!("[{label}]({href})")
            }
        })
        .into_owned();
    t = RE_IMG_TAG
        .replace_all(&t, |c: &regex::Captures| {
            let tag = &c[0];
            let src = RE_IMG_SRC.captures(tag).map(|m| m[1].to_string());
            let alt = RE_IMG_ALT
                .captures(tag)
                .map(|m| m[1].to_string())
                .unwrap_or_default();
            match src {
                Some(s) => format!("![{alt}]({s})"),
                None => String::new(),
            }
        })
        .into_owned();
    t = RE_SUMMARY
        .replace_all(&t, |c: &regex::Captures| {
            format!("**{}**\n\n", js_trim(&RE_ANY_TAG.replace_all(&c[1], "")))
        })
        .into_owned();
    t = RE_LI.replace_all(&t, "\n- ").into_owned();
    t = RE_BR.replace_all(&t, "\n").into_owned();
    t = RE_HR.replace_all(&t, "\n\n---\n\n").into_owned();
    t = RE_BLOCK_END.replace_all(&t, "\n\n").into_owned();
    t = RE_ANY_TAG.replace_all(&t, "").into_owned();
    t = t
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    t = RE_MANY_NL.replace_all(&t, "\n\n").into_owned();
    t
}

// ---------- renderMd ----------

re!(RE_HEADING, r"^(#{1,6})\s+(.*)$");
re!(RE_HR_LINE, r"^\s*(---|\*\*\*|___)\s*$");
re!(RE_QUOTE, r"^>\s?");
re!(RE_ORDERED_ITEM, r"^\s*\d+\.\s+");
re!(RE_BULLET_ITEM, r"^\s*[-*+]\s+");
re!(RE_TASK, r"^\[([ xX])\]\s+");

fn render_md(md: &str) -> String {
    let normalized = md.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = normalized.split('\n').map(|s| s.to_string()).collect();
    let mut out: Vec<String> = Vec::new();
    let mut para: Vec<String> = Vec::new();
    let mut i = 0usize;

    fn flush(para: &mut Vec<String>, out: &mut Vec<String>) {
        if !para.is_empty() {
            let joined = para
                .iter()
                .map(|p| inline(p))
                .collect::<Vec<_>>()
                .join("<br>");
            out.push(format!("<p>{joined}</p>"));
            para.clear();
        }
    }

    while i < lines.len() {
        let line = lines[i].clone();
        if line.starts_with("```") {
            flush(&mut para, &mut out);
            let mut code: Vec<String> = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].starts_with("```") {
                code.push(lines[i].clone());
                i += 1;
            }
            i += 1;
            out.push(format!(
                "<pre><code>{}</code></pre>",
                esc_str(&code.join("\n"))
            ));
            continue;
        }
        if js_trim(&line).is_empty() {
            flush(&mut para, &mut out);
            i += 1;
            continue;
        }
        if let Some(c) = RE_HEADING.captures(&line) {
            flush(&mut para, &mut out);
            let lv = std::cmp::min(c[1].chars().count() + 2, 6);
            out.push(format!("<h{lv}>{}</h{lv}>", inline(&c[2])));
            i += 1;
            continue;
        }
        if RE_HR_LINE.is_match(&line) {
            flush(&mut para, &mut out);
            out.push("<hr>".to_string());
            i += 1;
            continue;
        }
        if RE_QUOTE.is_match(&line) {
            flush(&mut para, &mut out);
            let mut q: Vec<String> = Vec::new();
            while i < lines.len() && RE_QUOTE.is_match(&lines[i]) {
                q.push(RE_QUOTE.replace(&lines[i], "").into_owned());
                i += 1;
            }
            out.push(format!(
                "<blockquote>{}</blockquote>",
                q.iter().map(|x| inline(x)).collect::<Vec<_>>().join("<br>")
            ));
            continue;
        }
        if is_table_start(&lines, i) {
            flush(&mut para, &mut out);
            let head_cells = split_row(&lines[i]);
            let aligns: Vec<&'static str> = split_row(&lines[i + 1])
                .iter()
                .map(|c| align_of(c))
                .collect();
            let mut rows: Vec<Vec<String>> = vec![head_cells];
            i += 2;
            while i < lines.len() && !js_trim(&lines[i]).is_empty() && lines[i].contains('|') {
                rows.push(split_row(&lines[i]));
                i += 1;
            }
            out.push(render_table(&rows, &aligns));
            continue;
        }
        let ordered = RE_ORDERED_ITEM.is_match(&line);
        if ordered || RE_BULLET_ITEM.is_match(&line) {
            flush(&mut para, &mut out);
            let re = if ordered {
                &*RE_ORDERED_ITEM
            } else {
                &*RE_BULLET_ITEM
            };
            let mut items: Vec<String> = Vec::new();
            while i < lines.len() && re.is_match(&lines[i]) {
                let mut txt = re.replace(&lines[i], "").into_owned();
                if let Some(c) = RE_TASK.captures(&txt) {
                    let on = c[1].eq_ignore_ascii_case("x");
                    txt = txt.chars().skip(c[0].chars().count()).collect();
                    items.push(format!(
                        "<li class=\"md-task\"><input type=\"checkbox\" disabled{}> {}</li>",
                        if on { " checked" } else { "" },
                        inline(&txt)
                    ));
                } else {
                    items.push(format!("<li>{}</li>", inline(&txt)));
                }
                i += 1;
            }
            out.push(format!(
                "{}{}{}",
                if ordered { "<ol>" } else { "<ul>" },
                items.join(""),
                if ordered { "</ol>" } else { "</ul>" }
            ));
            continue;
        }
        para.push(line);
        i += 1;
    }
    flush(&mut para, &mut out);
    out.join("\n")
}

// ---------- parseMd ----------

re!(RE_FRONT, r"(?s)^---\n(.*?)\n---\n?");
re!(RE_FRONT_KEY, r"(?i)^\s*(title|summary|date)\s*:\s*(.*)$");
re!(RE_H1, r"(?m)^#\s+(.+)$");
re!(RE_H1_LINE, r"(?m)^#\s+.+\n?");
re!(RE_EXT, r"(?i)\.(md|markdown|txt)$");
re!(RE_DATE, r"^\d{4}-\d{2}-\d{2}$");
re!(RE_SUM_SKIP, r"^(#|!\[|```|[-*+>|]\s|\d+\.\s)");
re!(RE_SUM_STRIP, r"[*_`>\[\]]");
re!(RE_PAREN, r"\(([^)]*)\)");
re!(RE_WS, r"\s+");
re!(RE_QUOTES, r#"^["']|["']$"#);

fn parse_md(text: &str, file_name: &str) -> Value {
    let mut t = text.to_string();
    if t.starts_with('\u{feff}') {
        t = t.chars().skip(1).collect();
    }
    t = t.replace("\r\n", "\n").replace('\r', "\n");

    let mut meta: Vec<(String, String)> = Vec::new();
    let set = |meta: &mut Vec<(String, String)>, k: &str, v: String| {
        if let Some(slot) = meta.iter_mut().find(|(kk, _)| kk == k) {
            slot.1 = v;
        } else {
            meta.push((k.to_string(), v));
        }
    };
    let get = |meta: &Vec<(String, String)>, k: &str| -> Option<String> {
        meta.iter().find(|(kk, _)| kk == k).map(|(_, v)| v.clone())
    };

    if let Some(fm) = RE_FRONT.captures(&t) {
        let block = fm[1].to_string();
        for l in block.split('\n') {
            if let Some(k) = RE_FRONT_KEY.captures(l) {
                let key = k[1].to_lowercase();
                let val = RE_QUOTES.replace_all(js_trim(&k[2]), "").to_string();
                set(&mut meta, &key, val);
            }
        }
        t = t.chars().skip(fm[0].chars().count()).collect();
    }

    if get(&meta, "title").unwrap_or_default().is_empty()
        && let Some(h) = RE_H1.captures(&t)
    {
        set(&mut meta, "title", js_trim(&h[1]).to_string());
        t = RE_H1_LINE.replace(&t, "").into_owned();
    }
    if get(&meta, "title").unwrap_or_default().is_empty() {
        set(
            &mut meta,
            "title",
            RE_EXT.replace(file_name, "").into_owned(),
        );
    }

    let body = js_trim(&t).to_string();
    let mut summary = get(&meta, "summary").unwrap_or_default();
    if summary.is_empty() {
        for part in regex_split_blank(&body) {
            let s = js_trim(&part).to_string();
            if s.is_empty() || RE_SUM_SKIP.is_match(&s) {
                continue;
            }
            let no_marks = RE_SUM_STRIP.replace_all(&s, "");
            let no_paren = RE_PAREN.replace_all(&no_marks, "");
            let one = RE_WS.replace_all(&no_paren, " ");
            let trimmed = js_trim(&one);
            summary = trimmed.chars().take(120).collect();
            break;
        }
    }
    let date = match get(&meta, "date") {
        Some(d) if RE_DATE.is_match(&d) => d,
        _ => String::new(),
    };

    let mut obj = Map::new();
    obj.insert(
        "title".into(),
        Value::String(get(&meta, "title").unwrap_or_default()),
    );
    obj.insert("summary".into(), Value::String(summary));
    obj.insert("date".into(), Value::String(date));
    obj.insert("body".into(), Value::String(body));
    Value::Object(obj)
}

/// Splits on `\n\s*\n` (paragraph breaks), as the original does.
fn regex_split_blank(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '\n' {
            // look for \n \s* \n
            let mut k = i + 1;
            while k < chars.len() && chars[k].is_whitespace() && chars[k] != '\n' {
                k += 1;
            }
            if k < chars.len() && chars[k] == '\n' {
                out.push(std::mem::take(&mut buf));
                i = k + 1;
                continue;
            }
        }
        buf.push(chars[i]);
        i += 1;
    }
    out.push(buf);
    out
}

// ---------- exported ports ----------

/// Port of `render` (`js/md-node.mjs:11`).
pub fn render(md: Value) -> Result<Value, String> {
    let s = js_falsy_to_string(&md);
    Ok(Value::String(render_md(&html2md_str(&s))))
}

/// Port of `html2md` (`js/md-node.mjs:14`).
pub fn html2md(html: Value) -> Result<Value, String> {
    let s = js_falsy_to_string(&html);
    Ok(Value::String(html2md_str(&s)))
}

/// Port of `esc` (`js/md-node.mjs:17`).
pub fn esc(s: Value) -> Result<Value, String> {
    let s = as_str(&s, "s")?;
    Ok(Value::String(esc_str(&s)))
}

/// Port of `parse` (`js/md-node.mjs:20`).
pub fn parse(text: Value, file_name: Value) -> Result<Value, String> {
    let t = js_falsy_to_string(&text);
    let f = js_falsy_to_string(&file_name);
    let _ = json!(null);
    Ok(parse_md(&t, &f))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn esc_escapes_five() {
        assert_eq!(esc_str("a&<>\"'"), "a&amp;&lt;&gt;&quot;&#39;");
    }

    #[test]
    fn inline_keeps_link() {
        let out = inline("[a](https://x.y/z)");
        assert_eq!(
            out,
            "<a href=\"https://x.y/z\" target=\"_blank\" rel=\"nofollow noopener\">a</a>"
        );
    }
}

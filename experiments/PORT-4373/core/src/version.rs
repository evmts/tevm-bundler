//! Version pragmas.

pub type Version = [u32; 3];

pub fn parse(s: &str) -> Option<Version> {
    let mut it = s.split('.').map(|n| n.parse().ok());
    let v = [it.next()??, it.next()??, it.next()??];
    it.next().is_none().then_some(v)
}

/// Whether a pragma such as `^0.8.20` or `>=0.8.4 <0.9.0 || 0.7.6` admits a version. None for
/// forms that are not understood.
pub fn admits(text: &str, v: Version) -> Option<bool> {
    let mut any = false;
    for part in text.split("||") {
        let mut all = true;
        let mut rest = part.trim_start();
        if rest.is_empty() {
            return None;
        }
        while !rest.is_empty() {
            let digit = rest.find(|c: char| c.is_ascii_digit())?;
            let op = rest[..digit].trim();
            let tail = &rest[digit..];
            let end = tail.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(tail.len());
            let w = parse(&tail[..end])?;
            all &= match op {
                "" | "=" => v == w,
                ">=" => v >= w,
                ">" => v > w,
                "<=" => v <= w,
                "<" => v < w,
                "^" if w[0] == 0 && w[1] == 0 => return None,
                "^" => v >= w && v[0] == w[0] && (w[0] > 0 || v[1] == w[1]),
                "~" => v >= w && v[..2] == w[..2],
                _ => return None,
            };
            rest = tail[end..].trim_start();
        }
        any |= all;
    }
    Some(any)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        let v = [0, 8, 39];
        let yes = ["^0.8.0", ">=0.8.0 <0.9.0", ">= 0.8.4", "0.8.39", "=0.8.39", "~0.8.1", "0.7.6 || ^0.8.2", ">0.6.0<=0.8.39"];
        let no = ["0.8.20", "^0.7.0", "<0.8.0", ">0.8.39", "=0.7.6", "^0.8.40"];
        assert!(yes.iter().all(|p| admits(p, v) == Some(true)));
        assert!(no.iter().all(|p| admits(p, v) == Some(false)));
        assert!(["", "*", "0.8.x", "0.8", "0.8.0 - 0.8.9", "^", "||", "é0.8.1"].iter().all(|p| admits(p, v).is_none()));
    }
}

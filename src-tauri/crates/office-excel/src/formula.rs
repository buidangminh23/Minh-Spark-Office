const ARRAY_FUNCTIONS: [&str; 39] = [
    "BYCOL", "BYROW", "CHOOSECOLS", "CHOOSEROWS", "DROP", "EXPAND", "FILTER", "FILTERXML", "FREQUENCY", "GROUPBY", "GROWTH", "HSTACK", "LINEST", "LOGEST", "MAKEARRAY",
    "MAP", "MINVERSE", "MMULT", "MODE.MULT", "MUNIT", "PIVOTBY", "RANDARRAY", "REDUCE", "REGEXEXTRACT", "SCAN", "SEQUENCE", "SORT", "SORTBY", "TAKE", "TEXTSPLIT",
    "TOCOL", "TOROW", "TRANSPOSE", "TREND", "TRIMRANGE", "UNIQUE", "VSTACK", "WRAPCOLS", "WRAPROWS",
];
const RANGE_FUNCTIONS: [&str; 137] = [
    "AGGREGATE", "AND", "AREAS", "ARRAYTOTEXT", "AVEDEV", "AVERAGE", "AVERAGEA", "AVERAGEIF", "AVERAGEIFS", "CELL", "CHISQ.TEST", "CHITEST", "COLUMNS", "CONCAT",
    "CORREL", "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS", "COVAR", "COVARIANCE.P", "COVARIANCE.S", "DAVERAGE", "DCOUNT", "DCOUNTA", "DEVSQ", "DGET", "DMAX",
    "DMIN", "DPRODUCT", "DSTDEV", "DSTDEVP", "DSUM", "DVAR", "DVARP", "F.TEST", "FORECAST", "FORECAST.ETS", "FORECAST.ETS.CONFINT", "FORECAST.ETS.SEASONALITY",
    "FORECAST.ETS.STAT", "FORECAST.LINEAR", "FTEST", "FVSCHEDULE", "GCD", "GEOMEAN", "GETPIVOTDATA", "HARMEAN", "HLOOKUP", "INDEX", "INTERCEPT", "IRR", "ISREF", "KURT",
    "LARGE", "LCM", "LOOKUP", "MATCH", "MAX", "MAXA", "MAXIFS", "MDETERM", "MEDIAN", "MIN", "MINA", "MINIFS", "MIRR", "MODE", "MODE.SNGL", "MULTINOMIAL", "NETWORKDAYS",
    "NETWORKDAYS.INTL", "NPV", "OFFSET", "OR", "PEARSON", "PERCENTILE", "PERCENTILE.EXC", "PERCENTILE.INC", "PERCENTOF", "PERCENTRANK", "PERCENTRANK.EXC",
    "PERCENTRANK.INC", "PROB", "PRODUCT", "QUARTILE", "QUARTILE.EXC", "QUARTILE.INC", "RANK", "RANK.AVG", "RANK.EQ", "ROWS", "RSQ", "SERIESSUM", "SHEET", "SINGLE",
    "SKEW", "SKEW.P", "SLOPE", "SMALL", "STDEV", "STDEV.P", "STDEV.S", "STDEVA", "STDEVP", "STDEVPA", "STEYX", "SUBTOTAL", "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT",
    "SUMSQ", "SUMX2MY2", "SUMX2PY2", "SUMXMY2", "T.TEST", "TEXTJOIN", "TRIMMEAN", "TTEST", "VAR", "VAR.P", "VAR.S", "VARA", "VARP", "VARPA", "VLOOKUP", "WORKDAY",
    "WORKDAY.INTL", "XIRR", "XLOOKUP", "XMATCH", "XNPV", "XOR", "Z.TEST", "ZTEST",
];
const NATIVE_ARRAY_FUNCTIONS: [&str; 8] = [
    "AGGREGATE", "FREQUENCY", "INDEX", "LOOKUP", "MDETERM", "MINVERSE", "MMULT", "SUMPRODUCT",
];
const KEPT_WHOLE: [&str; 7] = ["ROW", "COLUMN", "OFFSET", "CHOOSE", "N", "T", "IF"];
const STORAGE_PREFIXES: [&str; 4] = ["_xlfn.", "_xlws.", "_xlpm.", "_xleta."];
const SPILL_ANCHORS: [&str; 2] = ["ANCHORARRAY", "SINGLE"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Reference,
    Name,
    Function,
    Text,
    Space,
    Bracket,
    Operator,
}

#[derive(Clone, Debug)]
struct Token {
    kind: Kind,
    text: String,
    prefix: usize,
}

fn is_word(letter: char) -> bool {
    letter.is_alphanumeric() || matches!(letter, '_' | '.')
}

fn while_true(text: &str, test: impl Fn(char) -> bool) -> usize {
    text.find(|letter: char| !test(letter)).unwrap_or(text.len())
}

fn quoted_length(text: &str, quote: char) -> Option<usize> {
    let mut letters = text.char_indices().skip(1).peekable();
    while let Some((at, letter)) = letters.next() {
        if letter == quote && letters.next_if(|(_, next)| *next == quote).is_none() {
            return Some(at + 1);
        }
    }
    None
}

fn sheet_word(text: &str) -> usize {
    if text.starts_with(|letter: char| letter.is_alphabetic() || letter == '_') { while_true(text, is_word) } else { 0 }
}

fn prefix_length(text: &str) -> usize {
    let end = if text.starts_with('\'') {
        quoted_length(text, '\'').filter(|&end| end > 2).unwrap_or(0)
    } else {
        let book = if text.starts_with('[') { text.find(']').map_or(0, |end| end + 1) } else { 0 };
        let first = sheet_word(&text[book..]);
        let second = text[book + first..].strip_prefix(':').map_or(0, sheet_word);
        match (first, second) {
            (0, _) => 0,
            (first, 0) => book + first,
            (first, second) => book + first + 1 + second,
        }
    };
    if end > 0 && text[end..].starts_with('!') { end + 1 } else { 0 }
}

fn ends_word(rest: &str) -> bool {
    !rest.starts_with(|letter: char| is_word(letter) || matches!(letter, '(' | '!'))
}

fn axis_length(text: &str, letters: bool) -> usize {
    let mark = usize::from(text.starts_with('$'));
    let rest = &text[mark..];
    let (length, most) = if letters { (while_true(rest, |letter| letter.is_ascii_alphabetic()), 3) } else { (while_true(rest, |letter| letter.is_ascii_digit()), 7) };
    if (1..=most).contains(&length) { mark + length } else { 0 }
}

fn cell_length(text: &str) -> usize {
    let column = axis_length(text, true);
    let row = if column > 0 { axis_length(&text[column..], false) } else { 0 };
    if row > 0 && ends_word(&text[column + row..]) { column + row } else { 0 }
}

fn reference_length(text: &str) -> usize {
    let first = cell_length(text);
    if first > 0 {
        let gap = first + while_true(&text[first..], char::is_whitespace);
        let Some(rest) = text[gap..].strip_prefix(':') else { return first };
        let start = while_true(rest, char::is_whitespace);
        let second = cell_length(&rest[start..]);
        return if second > 0 { gap + 1 + start + second } else { first };
    }
    let line = |letters: bool| {
        let first = axis_length(text, letters);
        let second = if first > 0 { text[first..].strip_prefix(':').map_or(0, |rest| axis_length(rest, letters)) } else { 0 };
        let end = first + 1 + second;
        (second > 0 && ends_word(&text[end..])).then_some(end)
    };
    line(true).or_else(|| line(false)).unwrap_or(0)
}

fn name_length(text: &str) -> usize {
    let prefix = prefix_length(text);
    let rest = &text[prefix..];
    let starts = rest.starts_with(|letter: char| letter.is_alphabetic() || matches!(letter, '_' | '\\'));
    if starts { prefix + while_true(rest, |letter| is_word(letter) || matches!(letter, '\\' | '?')) } else { 0 }
}

fn error_length(text: &str) -> usize {
    if text.starts_with("#N/A") {
        return 4;
    }
    let Some(rest) = text.strip_prefix('#').filter(|rest| rest.starts_with(|letter: char| letter.is_ascii_uppercase())) else { return 0 };
    let word = while_true(rest, |letter| letter.is_ascii_uppercase() || letter.is_ascii_digit() || matches!(letter, '/' | '_'));
    if rest[word..].starts_with(['!', '?']) { word + 2 } else { 0 }
}

fn number_length(text: &str) -> usize {
    let whole = while_true(text, |letter| letter.is_ascii_digit());
    let fraction = text[whole..].strip_prefix('.').map(|rest| while_true(rest, |letter| letter.is_ascii_digit()));
    let end = match (whole, fraction) {
        (0, None | Some(0)) => return 0,
        (whole, fraction) => whole + fraction.map_or(0, |digits| digits + 1),
    };
    let Some(power) = text[end..].strip_prefix(['e', 'E']) else { return end };
    let sign = usize::from(power.starts_with(['+', '-']));
    let digits = while_true(&power[sign..], |letter| letter.is_ascii_digit());
    if digits > 0 { end + 1 + sign + digits } else { end }
}

fn bracket_length(text: &str) -> usize {
    let mut depth = 0;
    let mut letters = text.char_indices();
    while let Some((at, letter)) = letters.next() {
        match letter {
            '\'' => drop(letters.next()),
            '[' => depth += 1,
            ']' if depth == 1 => return at + 1,
            ']' => depth -= 1,
            _ => {}
        }
    }
    text.len()
}

fn next_token(text: &str) -> (Kind, usize, usize) {
    if text.starts_with('"') {
        if let Some(end) = quoted_length(text, '"') {
            return (Kind::Text, end, 0);
        }
    }
    let error = error_length(text);
    if error > 0 {
        return (Kind::Text, error, 0);
    }
    let prefix = prefix_length(text);
    let reference = reference_length(&text[prefix..]);
    if reference > 0 {
        return (Kind::Reference, prefix + reference, prefix);
    }
    let name = name_length(text);
    if name > 0 {
        return (if text[name..].starts_with('(') { Kind::Function } else { Kind::Name }, name, 0);
    }
    let number = number_length(text);
    if number > 0 {
        return (Kind::Text, number, 0);
    }
    let space = while_true(text, char::is_whitespace);
    if space > 0 {
        return (Kind::Space, space, 0);
    }
    if text.starts_with('[') {
        return (Kind::Bracket, bracket_length(text), 0);
    }
    let pair = ["<>", "<=", ">="].iter().any(|pair| text.starts_with(pair));
    (Kind::Operator, if pair { 2 } else { text.chars().next().map_or(1, char::len_utf8) }, 0)
}

fn tokens(formula: &str) -> Vec<Token> {
    let mut found = Vec::new();
    let mut rest = formula;
    while !rest.is_empty() {
        let (kind, length, prefix) = next_token(rest);
        let (text, after) = rest.split_at(length);
        found.push(Token { kind, text: text.to_owned(), prefix });
        rest = after;
    }
    found
}

fn storage_prefix(text: &str) -> usize {
    let mut at = 0;
    while let Some(prefix) = STORAGE_PREFIXES.iter().find(|prefix| text.get(at..at + prefix.len()).is_some_and(|part| part.eq_ignore_ascii_case(prefix))) {
        at += prefix.len();
    }
    at
}

fn without_storage_prefixes(tokens: &mut [Token]) {
    for index in 0..tokens.len() {
        let token = &tokens[index];
        if !matches!(token.kind, Kind::Function | Kind::Name) {
            continue;
        }
        let bare = token.text[storage_prefix(&token.text)..].to_owned();
        if bare.len() == token.text.len() || bare.is_empty() {
            continue;
        }
        let single = token.kind == Kind::Function && bare.eq_ignore_ascii_case("SINGLE");
        if single && tokens.get(index + 2).is_some_and(|token| token.kind == Kind::Reference) && tokens.get(index + 3).is_some_and(|token| token.text == ")") {
            tokens[index] = Token { kind: Kind::Operator, text: "@".to_owned(), prefix: 0 };
            tokens[index + 1].text.clear();
            tokens[index + 3].text.clear();
        } else {
            tokens[index].text = bare;
        }
    }
}

fn takes_scalar(name: &str, argument: usize) -> bool {
    match name {
        "VLOOKUP" | "HLOOKUP" | "MATCH" | "XLOOKUP" | "XMATCH" => argument == 0,
        "SUMIF" | "COUNTIF" | "AVERAGEIF" | "SMALL" | "LARGE" => argument == 1,
        "INDEX" => argument > 0,
        "COUNTIFS" => argument % 2 == 1,
        "SUMIFS" | "AVERAGEIFS" | "MAXIFS" | "MINIFS" => argument > 0 && argument.is_multiple_of(2),
        _ => false,
    }
}

fn holds(list: &[&str], name: &str) -> bool {
    list.contains(&name)
}

fn array_operands(tokens: &[Token]) -> Vec<usize> {
    let mut found = Vec::new();
    let mut stack: Vec<(String, usize)> = Vec::new();
    let solid = |token: &&Token| token.kind != Kind::Space && !token.text.is_empty();
    for (index, token) in tokens.iter().enumerate() {
        if token.kind == Kind::Operator {
            match token.text.as_str() {
                "(" => {
                    let called = index.checked_sub(1).map(|before| &tokens[before]).filter(|before| before.kind == Kind::Function);
                    stack.push((called.map_or_else(String::new, |called| called.text.to_uppercase()), 0));
                }
                ")" => drop(stack.pop()),
                "," => {
                    if let Some(frame) = stack.last_mut() {
                        frame.1 += 1;
                    }
                }
                _ => {}
            }
            continue;
        }
        if token.kind != Kind::Reference || !token.text[token.prefix..].contains(':') {
            continue;
        }
        let before = tokens[..index].iter().rfind(solid).map_or("", |token| token.text.as_str());
        let after = tokens[index + 1..].iter().find(solid).map_or("", |token| token.text.as_str());
        let (enclosing, argument) = stack.last().map_or(("", 0), |(name, argument)| (name.as_str(), *argument));
        if before == "@" || holds(&SPILL_ANCHORS, enclosing) {
            continue;
        }
        let alone = matches!(before, "(" | ",") && matches!(after, ")" | ",");
        if alone && holds(&RANGE_FUNCTIONS, enclosing) && !takes_scalar(enclosing, argument) {
            continue;
        }
        let native = stack.iter().any(|(name, _)| holds(&NATIVE_ARRAY_FUNCTIONS, name)) && !stack.iter().any(|(name, _)| name == "IF");
        if (native && !(alone && enclosing == "INDEX")) || (alone && holds(&KEPT_WHOLE, enclosing)) {
            continue;
        }
        found.push(index);
    }
    found
}

pub fn from_excel(formula: &str, array: bool) -> String {
    let prefixed = formula.contains("_xl") || formula.contains("_XL");
    if !prefixed && (array || !formula.contains(':')) {
        return formula.to_owned();
    }
    let mut tokens = tokens(formula);
    if prefixed {
        without_storage_prefixes(&mut tokens);
    }
    let is_array = |token: &Token| token.kind == Kind::Function && holds(&ARRAY_FUNCTIONS, &token.text.to_uppercase());
    if !array && !tokens.iter().any(is_array) {
        for index in array_operands(&tokens) {
            tokens[index].text.insert(0, '@');
        }
    }
    tokens.into_iter().map(|token| token.text).collect()
}

pub fn is_reference(formula: &str) -> bool {
    let prefix = prefix_length(formula);
    let rest = &formula[prefix..];
    let first = cell_length(rest);
    first > 0 && (rest.len() == first || rest[first..].strip_prefix(':').is_some_and(|second| !second.is_empty() && cell_length(second) == second.len()))
}

fn slid(text: &str, rows: i64, columns: i64) -> Option<String> {
    let mut out = String::with_capacity(text.len() + 2);
    for (index, corner) in text.split(':').enumerate() {
        if index > 0 {
            out.push(':');
        }
        let corner = corner.trim();
        let column = axis_length(corner, true);
        let row = &corner[column..];
        if let Some(letters) = corner[..column].strip_prefix('$') {
            out.push('$');
            out.push_str(letters);
        } else if column > 0 {
            let moved = i64::from(crate::address::column_index(&corner[..column])?) + columns;
            out.push_str(&crate::address::column_name(u32::try_from(moved).ok().filter(|&moved| moved < crate::address::MAX_COLUMNS)?));
        }
        if row.starts_with('$') || row.is_empty() {
            out.push_str(row);
        } else {
            let moved = row.parse::<i64>().ok()? + rows;
            out.push_str(&(1..=i64::from(crate::address::MAX_ROWS)).contains(&moved).then_some(moved)?.to_string());
        }
    }
    Some(out)
}

pub fn shifted(formula: &str, rows: i64, columns: i64) -> String {
    if (rows, columns) == (0, 0) {
        return formula.to_owned();
    }
    let slide = |token: Token| {
        if token.kind != Kind::Reference {
            return token.text;
        }
        let (prefix, reference) = token.text.split_at(token.prefix);
        format!("{prefix}{}", slid(reference, rows, columns).as_deref().unwrap_or("#REF!"))
    };
    tokens(formula).into_iter().map(slide).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_prefixes_leave_and_wide_operands_get_an_intersection_mark() {
        assert_eq!(from_excel("_xlfn.XLOOKUP(A1,B1:B9,C1:C9)", false), "XLOOKUP(A1,B1:B9,C1:C9)");
        assert_eq!(from_excel("SUM(A1:A3)*2", false), "SUM(A1:A3)*2");
        assert_eq!(from_excel("A1:A3*2", false), "@A1:A3*2");
        assert_eq!(from_excel("A1:A3*2", true), "A1:A3*2");
        assert_eq!(from_excel("SUMPRODUCT((A1:A3>1)*B1:B3)", false), "SUMPRODUCT((A1:A3>1)*B1:B3)");
        assert_eq!(from_excel("SUM(IF('Tháng 1'!A1:A3>1,1))", false), "SUM(IF(@'Tháng 1'!A1:A3>1,1))");
        assert_eq!(from_excel("_xlfn.SINGLE(A1:A3)+1", false), "@A1:A3+1");
        assert_eq!(from_excel("SUM(Lương!$B:$B)", false), "SUM(Lương!$B:$B)");
        assert_eq!(from_excel("SUM(_xlfn._xlws.FILTER(A1:A9,B1:B9=1))", false), "SUM(FILTER(A1:A9,B1:B9=1))");
    }

    #[test]
    fn shared_formulas_slide_only_their_relative_parts() {
        assert_eq!(shifted("A1+$B$2*SUM(C3:D$4)&\"A1\"", 1, 2), "C2+$B$2*SUM(E4:F$4)&\"A1\"");
        assert_eq!(shifted("LOG10(A1)+'Tháng 1'!A1+Bảng1[A1]", 1, 0), "LOG10(A2)+'Tháng 1'!A2+Bảng1[A1]");
        assert_eq!(shifted("A1+SUM(A:A,3:3)", -1, 0), "#REF!+SUM(A:A,2:2)");
    }

    #[test]
    fn a_name_holds_either_a_reference_or_a_formula() {
        assert!(is_reference("'Tháng 1'!$A$1:$B$9") && is_reference("Lương!$A$1"));
        assert!(!is_reference("SUM(A1:A2)") && !is_reference("0.1") && !is_reference("A1:A2*2"));
    }
}

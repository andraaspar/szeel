//! Scene analysis and rendering for the editor.
//!
//! - [`analyze`] parses a scene and describes its diagnostics and every
//!   `path` node: its points (with the source ranges of their coordinates,
//!   so the editor can rewrite them in place) and the Bézier segments
//!   Hobby's algorithm gives them, and where each of its gradients sits —
//!   and the tree of elements (paths, groups, defs, masks, uses) as written.
//! - [`scene`] parses a scene and scales it, ready for rendering.
//!
//! All source positions returned are UTF-16 code unit offsets, which is what
//! JavaScript strings index by.

use kdl::{KdlDocument, KdlNode};
use miette::{Severity, SourceSpan};
use serde::Serialize;

use szeel::geometry::Polyline;
use szeel::hobby::{Cubic, hobby_cusps};
use szeel::parse::{
    MAX_DIMENSION, MAX_PIXELS, Scene, distinct_points, ease_value, gradient_t, parse, parse_document,
};

/// Maps byte offsets in a UTF-8 string to UTF-16 offsets.
struct Offsets {
    /// `(byte offset, utf16 offset)` at every non-ASCII char boundary.
    marks: Vec<(usize, usize)>,
}

impl Offsets {
    fn new(src: &str) -> Offsets {
        let mut marks = Vec::new();
        let mut extra = 0usize; // utf16 offset minus byte offset, accumulated
        for (b, c) in src.char_indices() {
            let (l8, l16) = (c.len_utf8(), c.len_utf16());
            if l8 != l16 {
                extra += l8 - l16;
                marks.push((b + l8, b + l8 - extra));
            }
        }
        Offsets { marks }
    }

    fn map(&self, byte: usize) -> usize {
        match self.marks.partition_point(|&(b, _)| b <= byte) {
            0 => byte,
            i => {
                let (b, u) = self.marks[i - 1];
                u + (byte - b)
            }
        }
    }

    fn range(&self, s: SourceSpan) -> [usize; 2] {
        [self.map(s.offset()), self.map(s.offset() + s.len())]
    }
}

#[derive(Serialize)]
struct Diagnostic {
    severity: &'static str,
    message: String,
    label: Option<String>,
    help: Option<String>,
    range: [usize; 2],
}

#[derive(Serialize)]
struct Point {
    x: f64,
    y: f64,
    /// Source range of the whole `node` or `cusp` node.
    node: [usize; 2],
    /// Source ranges of the x and y values.
    xr: [usize; 2],
    yr: [usize; 2],
    /// Whether the curve may turn sharply here (a `cusp`, not a `node`).
    cusp: bool,
    /// Source range of the node name, `node` or `cusp`.
    nr: [usize; 2],
}

#[derive(Serialize)]
struct PathInfo {
    /// Source range of the whole `path` or `loop` node, children included.
    node: [usize; 2],
    /// Source range of the `path` or `loop` name.
    name: [usize; 2],
    id: Option<String>,
    closed: bool,
    /// "draw", "mask" or "defs".
    role: &'static str,
    points: Vec<Point>,
    /// Bézier segments, each `[x0, y0, x1, y1, x2, y2, x3, y3]`.
    curves: Vec<[f64; 8]>,
    gradients: Vec<GradientInfo>,
}

/// Where a gradient sits on its path, for drawing it.
#[derive(Serialize)]
struct GradientInfo {
    t: f64,
    /// Source range of the whole `gradient` node, and of its `t` value.
    node: [usize; 2],
    tr: [usize; 2],
    /// The point of the path the gradient runs out from, and the unit
    /// direction it runs in; `None` if the path has no curve or no side at `t`.
    origin: Option<[f32; 2]>,
    dir: Option<[f32; 2]>,
    /// Every `stop` node, in file order, so indices match `target=n`.
    colors: Vec<StopColor>,
    /// Its easing into the next gradient along `t`.
    #[serde(flatten)]
    ease: Ease,
}

/// The `ease=…` property of a `gradient` or `stop`, for showing and editing it.
#[derive(Serialize)]
struct Ease {
    /// The value, if it is a string; `None` if there is none or it isn't a string.
    ease: Option<String>,
    /// Source range of the whole `ease=…` entry, if there is one.
    er: Option<[usize; 2]>,
    /// Why the value is wrong, as szeel reports it; `None` if there is no
    /// `ease` or it is valid.
    error: Option<String>,
    /// Where a new `ease=…` goes: the end of the node's last entry.
    ea: usize,
}

impl Ease {
    fn of(node: &KdlNode, off: &Offsets) -> Ease {
        let entry = node.entry("ease");
        let end = node.entries().last().map(|e| e.span()).unwrap_or(node.name().span());
        Ease {
            ease: entry.and_then(|e| e.value().as_string()).map(str::to_owned),
            er: entry.map(|e| off.range(e.span())),
            error: entry.and_then(|e| ease_value(e.value()).err()),
            ea: off.map(end.offset() + end.len()),
        }
    }
}

/// A `stop` of a gradient, for showing and editing its colour.
#[derive(Serialize)]
struct StopColor {
    /// Source range of the whole `stop` node.
    node: [usize; 2],
    /// The distance; `None` if the stop doesn't give it as a number.
    d: Option<f64>,
    /// `[L, C, H, alpha]`; `None` if the stop doesn't give them as numbers.
    lcha: Option<[f64; 4]>,
    /// Source ranges of the values (distance, L, C, H and alpha, as far as given).
    args: Vec<[usize; 2]>,
    /// Its easing into the next stop.
    #[serde(flatten)]
    ease: Ease,
}

/// An element of the scene as it stands in the file, for the element list.
#[derive(Serialize)]
struct Element {
    /// "path", "loop", "group", "defs", "mask", "unmask" or "use".
    kind: &'static str,
    id: Option<String>,
    /// For a `use`, the id it draws.
    target: Option<String>,
    /// For a path or loop, its index in [`Analysis::paths`].
    path: Option<usize>,
    /// Source range of the node name.
    name: [usize; 2],
    children: Vec<Element>,
}

#[derive(Serialize)]
pub struct Analysis {
    ok: bool,
    width: u32,
    height: u32,
    diagnostics: Vec<Diagnostic>,
    paths: Vec<PathInfo>,
    /// The top-level elements, in file order (back first).
    elements: Vec<Element>,
}

/// A diagnostic as the editor shows it, from either kind of parse error.
fn diagnostic(
    off: &Offsets,
    severity: Severity,
    message: String,
    label: Option<String>,
    help: Option<String>,
    span: SourceSpan,
) -> Diagnostic {
    let severity = match severity {
        Severity::Error => "error",
        Severity::Warning => "warning",
        Severity::Advice => "info",
    };
    Diagnostic { severity, message, label, help, range: off.range(span) }
}

/// Parses `src` and describes it for the editor.
pub fn analyze(src: &str) -> Analysis {
    let off = Offsets::new(src);
    let mut out = Analysis {
        ok: false,
        width: 0,
        height: 0,
        diagnostics: Vec::new(),
        paths: Vec::new(),
        elements: Vec::new(),
    };
    match KdlDocument::parse_v2(src) {
        Err(e) => {
            for d in e.diagnostics {
                let message = d.message.unwrap_or_else(|| "syntax error".into());
                out.diagnostics.push(diagnostic(&off, d.severity, message, d.label, d.help, d.span));
            }
        }
        Ok(doc) => {
            let parsed = parse_document(&doc);
            for d in parsed.diagnostics {
                out.diagnostics.push(diagnostic(&off, d.severity, d.message, d.label, d.help, d.span));
            }
            if let Some(scene) = &parsed.scene {
                out.ok = true;
                out.width = scene.width;
                out.height = scene.height;
            } else if let Some(img) = doc.get("image") {
                let num = |k: &str| img.get(k).and_then(|v| v.as_integer()).unwrap_or(0);
                out.width = num("width").clamp(0, u32::MAX as i128) as u32;
                out.height = num("height").clamp(0, u32::MAX as i128) as u32;
            }
            // The scene has failed or not; outline whatever paths there are,
            // so the overlay keeps working while the text has semantic errors.
            out.elements = outline(&doc, "draw", &off, &mut out.paths);
        }
    }
    out
}

/// A finite number (`#nan` and `#inf` would reach the UI as `null`).
fn number(v: &kdl::KdlValue) -> Option<f64> {
    v.as_float()
        .or_else(|| v.as_integer().map(|i| i as f64))
        .filter(|x| x.is_finite())
}

/// Collects the paths under `doc` into `out`, and returns its elements.
fn outline(doc: &KdlDocument, role: &'static str, off: &Offsets, out: &mut Vec<PathInfo>) -> Vec<Element> {
    let mut elements = Vec::new();
    for node in doc.nodes() {
        let (kind, child_role) = match node.name().value() {
            "path" => ("path", role),
            "loop" => ("loop", role),
            "group" => ("group", role),
            "use" => ("use", role),
            "defs" => ("defs", "defs"),
            "mask" => ("mask", "mask"),
            "unmask" => ("unmask", "mask"),
            _ => continue,
        };
        let path = matches!(kind, "path" | "loop").then(|| {
            out.push(path_info(node, role, off));
            out.len() - 1
        });
        let children = node.children().map(|c| outline(c, child_role, off, out)).unwrap_or_default();
        let target = (kind == "use")
            .then(|| node.entries().iter().find(|e| e.name().is_none()))
            .flatten()
            .and_then(|e| e.value().as_string())
            .map(str::to_owned);
        elements.push(Element {
            kind,
            id: node.get("id").and_then(|v| v.as_string()).map(str::to_owned),
            target,
            path,
            name: off.range(node.name().span()),
            children,
        });
    }
    elements
}

fn path_info(node: &KdlNode, role: &'static str, off: &Offsets) -> PathInfo {
    let closed = node.name().value() == "loop";
    let id = node.get("id").and_then(|v| v.as_string()).map(str::to_owned);
    let mut points = Vec::new();
    for child in node.children().map(|d| d.nodes()).unwrap_or_default() {
        let cusp = match child.name().value() {
            "node" => false,
            "cusp" => true,
            _ => continue,
        };
        let args: Vec<_> = child.entries().iter().filter(|e| e.name().is_none()).collect();
        let [ex, ey] = args.as_slice() else { continue };
        let (Some(x), Some(y)) = (number(ex.value()), number(ey.value())) else {
            continue;
        };
        points.push(Point {
            x,
            y,
            node: off.range(child.span()),
            xr: off.range(ex.span()),
            yr: off.range(ey.span()),
            cusp,
            nr: off.range(child.name().span()),
        });
    }
    let cubics = cubics(&points, closed);
    let poly = (!cubics.is_empty()).then(|| Polyline::from_cubics(&cubics, closed));
    let gradients = node
        .children()
        .map(|d| d.nodes())
        .unwrap_or_default()
        .iter()
        .filter(|g| g.name().value() == "gradient")
        .filter_map(|g| {
            let te = g.entries().iter().find(|e| e.name().is_none())?;
            let t = number(te.value())?;
            let ray = gradient_t(t, closed).zip(poly.as_ref()).and_then(|(t, p)| p.ray(t));
            let stop_nodes: Vec<&KdlNode> = g
                .children()
                .map(|d| d.nodes())
                .unwrap_or_default()
                .iter()
                .filter(|s| s.name().value() == "stop")
                .collect();
            let args = |s: &KdlNode| -> Vec<Option<f64>> {
                s.entries().iter().filter(|e| e.name().is_none()).map(|e| number(e.value())).collect()
            };
            let colors = stop_nodes
                .iter()
                .map(|s| {
                    let a = args(s);
                    let get = |i: usize| a.get(i).copied().flatten();
                    let alpha = if a.len() > 4 { get(4) } else { Some(1.0) };
                    let lcha = match (get(1), get(2), get(3), alpha) {
                        (Some(l), Some(c), Some(h), Some(al)) => Some([l, c, h, al]),
                        _ => None,
                    };
                    StopColor {
                        node: off.range(s.span()),
                        d: get(0),
                        lcha,
                        args: s.entries().iter().filter(|e| e.name().is_none()).map(|e| off.range(e.span())).collect(),
                        ease: Ease::of(s, off),
                    }
                })
                .collect();
            Some(GradientInfo {
                t,
                node: off.range(g.span()),
                tr: off.range(te.span()),
                colors,
                origin: ray.map(|r| r.0),
                dir: ray.map(|r| r.1),
                ease: Ease::of(g, off),
            })
        })
        .collect();
    PathInfo {
        node: off.range(node.span()),
        name: off.range(node.name().span()),
        id,
        closed,
        role,
        curves: cubics
            .iter()
            .map(|[a, b, c, d]| [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]])
            .collect(),
        gradients,
        points,
    }
}

/// The curve through the points, as the renderer draws it.
fn cubics(points: &[Point], closed: bool) -> Vec<Cubic> {
    let xy: Vec<[f64; 2]> = points.iter().map(|p| [p.x, p.y]).collect();
    let cusp: Vec<bool> = points.iter().map(|p| p.cusp).collect();
    match distinct_points(&xy, &cusp, closed) {
        Some((pts, cusps)) => hobby_cusps(&pts, &cusps, closed),
        None => Vec::new(),
    }
}

/// Scales a scene's geometry and gradient distances by `s`, if the image
/// stays within szeel's size limits.
fn scale(scene: &mut Scene, s: f64) -> Result<(), String> {
    if !(s.is_finite() && s > 0.0) {
        return Err(format!("Cannot scale by {s}"));
    }
    let size = |n: u32| (n as f64 * s).round().max(1.0);
    let (w, h) = (size(scene.width), size(scene.height));
    if w > MAX_DIMENSION as f64 || h > MAX_DIMENSION as f64 || w * h > MAX_PIXELS as f64 {
        return Err(format!(
            "At {s}× the image would be {w} × {h} pixels, more than {} million",
            MAX_PIXELS / 1_000_000
        ));
    }
    scene.width = w as u32;
    scene.height = h as u32;
    for p in &mut scene.paths {
        for pt in &mut p.points {
            pt[0] *= s;
            pt[1] *= s;
        }
        for g in &mut p.gradients {
            for stop in &mut g.stops {
                stop.dist *= s as f32;
            }
        }
    }
    Ok(())
}

/// Parses `src` and scales it by `scale_by`, or says why it cannot.
pub fn scene(src: &str, scale_by: f64) -> Result<Scene, String> {
    let mut scene = parse(src)
        .ok()
        .and_then(|p| p.scene)
        .ok_or("The scene has errors")?;
    if scale_by != 1.0 {
        scale(&mut scene, scale_by)?;
    }
    Ok(scene)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The part of `src` that a `[from, to]` range from the analysis covers.
    fn slice<'a>(src: &'a str, r: &serde_json::Value) -> &'a str {
        &src[r[0].as_u64().unwrap() as usize..r[1].as_u64().unwrap() as usize]
    }

    #[test]
    fn spans_cover_values() {
        let src = "image width=10 height=10\nloop {\n    node 1 2.5\n    node 7 8 // c\n    gradient 0 { stop 0 0.5 0.1 0; }\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let p = &a["paths"][0];
        let s = |r| slice(src, r);
        assert_eq!(s(&p["points"][0]["xr"]), "1");
        assert_eq!(s(&p["points"][0]["yr"]), "2.5");
        assert_eq!(s(&p["points"][1]["yr"]), "8");
        assert_eq!(p["curves"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn cusps() {
        let src = "image width=10 height=10\npath {\n    node 0 0\n    cusp 5 5\n    node 9 0\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let pts = &a["paths"][0]["points"];
        let s = |r| slice(src, r);
        assert_eq!(pts[0]["cusp"], false);
        assert_eq!(s(&pts[0]["nr"]), "node");
        assert_eq!(pts[1]["cusp"], true);
        assert_eq!(s(&pts[1]["nr"]), "cusp");
        assert_eq!(pts[2]["cusp"], false);
        // Two straight segments meeting at the cusp.
        let c = a["paths"][0]["curves"].as_array().unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!(c[0][2].as_f64().unwrap(), 5.0 / 3.0);
    }

    #[test]
    fn elements_and_gradients() {
        let src = "image width=10 height=10\ndefs { path id=\"a\" { node 0 0; node 10 0; gradient 1.5 { stop 0 0 0 0; stop 4 0 0 0 0; } } }\ngroup { loop { node 0 0; node 5 0; node 5 5; mask { use \"a\"; } } }\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let e = &a["elements"];
        assert_eq!(e[0]["kind"], "defs");
        assert_eq!(e[0]["children"][0]["path"], 0);
        assert_eq!(e[1]["kind"], "group");
        let l = &e[1]["children"][0];
        assert_eq!((&l["kind"], &l["path"]), (&"loop".into(), &1.into()));
        assert_eq!(l["children"][0]["kind"], "mask");
        assert_eq!(l["children"][0]["children"][0]["target"], "a");
        let g = &a["paths"][0]["gradients"][0];
        assert_eq!(g["origin"], serde_json::json!([5.0, 0.0]));
        assert_eq!(g["dir"], serde_json::json!([0.0, -1.0]));
        assert_eq!(g["colors"][1]["lcha"], serde_json::json!([0.0, 0.0, 0.0, 0.0]));
        assert_eq!(g["colors"][0]["lcha"][3], 1.0);
        let r = |v| slice(src, v);
        assert_eq!(r(&g["tr"]), "1.5");
        assert!(r(&g["colors"][1]["node"]).starts_with("stop 4"));
        assert_eq!(g["colors"][1]["d"], 4.0);
        let args: Vec<&str> = g["colors"][1]["args"].as_array().unwrap().iter().map(r).collect();
        assert_eq!(args, ["4", "0", "0", "0", "0"]);
    }

    #[test]
    fn easing() {
        let src = "image width=10 height=10\npath {\n    node 0 0\n    node 9 0\n    gradient 1 ease=in {\n        stop 0 0 0 0 ease=\"steps(3)\" target=1 // c\n        stop 2 0 0 0 1;\n        stop 4 0 0 0 ease=1\n    }\n    gradient 3 { stop 0 0 0 0; }\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let r = |v| slice(src, v);
        let at = |v: &serde_json::Value| &src[..v.as_u64().unwrap() as usize];
        let g = &a["paths"][0]["gradients"];
        assert_eq!(g[0]["ease"], "in");
        assert_eq!(r(&g[0]["er"]), "ease=in");
        assert!(at(&g[0]["ea"]).ends_with("gradient 1 ease=in"));
        assert_eq!(g[1]["ease"], serde_json::Value::Null);
        assert_eq!(g[1]["er"], serde_json::Value::Null);
        assert!(at(&g[1]["ea"]).ends_with("gradient 3"));
        let c = &g[0]["colors"];
        assert_eq!(c[0]["ease"], "steps(3)");
        assert_eq!(r(&c[0]["er"]), "ease=\"steps(3)\"");
        assert!(at(&c[0]["ea"]).ends_with("target=1"));
        assert!(at(&c[1]["ea"]).ends_with("stop 2 0 0 0 1"));
        // Not a string: no value, but the entry is there to replace.
        assert_eq!(c[2]["ease"], serde_json::Value::Null);
        assert_eq!(r(&c[2]["er"]), "ease=1");
    }

    #[test]
    fn easing_errors() {
        let src = "image width=10 height=10\npath {\n    node 0 0\n    node 9 0\n    gradient 1 ease=\"wobble\" {\n        stop 0 0 0 0 ease=1\n        stop 2 0 0 0 ease=\"steps(3)\"\n        stop 4 0 0 0\n    }\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let g = &a["paths"][0]["gradients"][0];
        let c = &g["colors"];
        // Invalid string, not a string, valid, none.
        assert_eq!(g["error"], "bad `ease`: unknown easing function `wobble`");
        assert_eq!(c[0]["error"], "`ease` must be a string");
        assert_eq!(c[1]["error"], serde_json::Value::Null);
        assert_eq!(c[2]["error"], serde_json::Value::Null);
        // The same messages the Problems panel shows.
        let messages: Vec<_> = a["diagnostics"].as_array().unwrap().iter().map(|d| &d["message"]).collect();
        assert!(messages.contains(&&g["error"]), "{messages:?}");
        assert!(messages.contains(&&c[0]["error"]), "{messages:?}");
    }

    #[test]
    fn non_finite_numbers_are_skipped() {
        let src = "image width=10 height=10\npath {\n    node 0 0\n    node #nan 1\n    node 5 #inf\n    node 9 9\n    gradient #nan { stop 0 0 0 0; }\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        let p = &a["paths"][0];
        assert_eq!(p["points"].as_array().unwrap().len(), 2);
        assert_eq!(p["curves"].as_array().unwrap().len(), 1);
        assert!(p["gradients"].as_array().unwrap().is_empty());
    }

    /// A gradient's marker sits where the renderer puts it, even for a `t`
    /// that `f32` would round onto the other side.
    #[test]
    fn gradient_marker_stays_on_its_side() {
        let src = "image width=10 height=10\nloop {\n    node 0 0\n    node 9 0\n    node 9 9\n    gradient 1.99999999999 { stop 0 0 0 0; }\n}\n";
        let a = serde_json::to_value(analyze(src)).unwrap();
        assert!(a["paths"][0]["gradients"][0]["origin"].is_array());
    }

    #[test]
    fn scaling_respects_the_size_limits() {
        let src = "image width=10000 height=5000\npath { node 0 0; node 9 9; gradient 0 { stop 0 0 0 0; } }\n";
        let s = scene(src, 1.4).unwrap();
        assert_eq!((s.width, s.height), (14000, 7000));
        assert!(scene(src, 2.0).unwrap_err().contains("more than 100 million"));
        assert!(scene(src, 0.0).is_err() && scene(src, f64::NAN).is_err());
        assert_eq!(scene("image width=1 height=1\nbad", 1.0).unwrap_err(), "The scene has errors");
    }

    #[test]
    fn utf16_offsets() {
        let o = Offsets::new("aé😀b");
        assert_eq!(o.map(0), 0);
        assert_eq!(o.map(1), 1);
        assert_eq!(o.map(3), 2); // after é (2 bytes, 1 unit)
        assert_eq!(o.map(7), 4); // after 😀 (4 bytes, 2 units)
        assert_eq!(o.map(8), 5);
    }
}

//! Flattened path geometry: polyline with cumulative arc length, closest-point
//! queries, the mapping from a closest point to the gradient coordinate `t`,
//! and conservative bounds used to cull segments per block of pixels.

use crate::hobby::Cubic;

/// Maximum distance between a Bézier curve and its flattened polyline, in px.
pub const FLATTEN_TOLERANCE: f64 = 0.05;

/// Segments per culling chunk.
const CHUNK: usize = 16;

/// One polyline segment, prepared for closest-point queries.
#[derive(Clone, Copy, Debug)]
pub struct Seg {
    pub ax: f32,
    pub ay: f32,
    pub dx: f32,
    pub dy: f32,
    /// `1 / |d|²`, or 0 for a degenerate segment.
    pub inv_len2: f32,
    /// Arc length at the segment start.
    pub s0: f32,
    /// Segment length.
    pub len: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct Aabb {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

impl Aabb {
    pub const EMPTY: Aabb = Aabb {
        x0: f32::INFINITY,
        y0: f32::INFINITY,
        x1: f32::NEG_INFINITY,
        y1: f32::NEG_INFINITY,
    };

    pub fn add(&mut self, x: f32, y: f32) {
        self.x0 = self.x0.min(x);
        self.y0 = self.y0.min(y);
        self.x1 = self.x1.max(x);
        self.y1 = self.y1.max(y);
    }

    pub fn grow(self, r: f32) -> Aabb {
        Aabb {
            x0: self.x0 - r,
            y0: self.y0 - r,
            x1: self.x1 + r,
            y1: self.y1 + r,
        }
    }

    pub fn is_empty(&self) -> bool {
        !(self.x0 <= self.x1 && self.y0 <= self.y1)
    }

    pub fn union(self, o: Aabb) -> Aabb {
        Aabb {
            x0: self.x0.min(o.x0),
            y0: self.y0.min(o.y0),
            x1: self.x1.max(o.x1),
            y1: self.y1.max(o.y1),
        }
    }

    /// The overlap of two boxes, or [`Aabb::EMPTY`].
    pub fn intersect(self, o: Aabb) -> Aabb {
        let r = Aabb {
            x0: self.x0.max(o.x0),
            y0: self.y0.max(o.y0),
            x1: self.x1.min(o.x1),
            y1: self.y1.min(o.y1),
        };
        if r.is_empty() { Aabb::EMPTY } else { r }
    }

    pub fn overlaps(&self, o: &Aabb) -> bool {
        self.x0 <= o.x1 && o.x0 <= self.x1 && self.y0 <= o.y1 && o.y0 <= self.y1
    }

    /// Squared distance between two boxes (0 if they overlap).
    #[inline]
    fn dist2(&self, o: &Aabb) -> f32 {
        let dx = (o.x0 - self.x1).max(self.x0 - o.x1).max(0.0);
        let dy = (o.y0 - self.y1).max(self.y0 - o.y1).max(0.0);
        dx * dx + dy * dy
    }
}

#[derive(Clone, Debug)]
struct Chunk {
    bbox: Aabb,
    /// A point on the path inside this chunk (its first vertex).
    px: f32,
    py: f32,
    first: u32,
    end: u32,
}

/// A flattened path.
#[derive(Clone, Debug)]
pub struct Polyline {
    pub closed: bool,
    pub segs: Vec<Seg>,
    /// Unit tangent used to decide the side when the closest point is the
    /// vertex at the start of segment `i` (the bisector of the two segments
    /// meeting there).
    vertex_tangent: Vec<[f32; 2]>,
    chunks: Vec<Chunk>,
    pub length: f32,
    pub bbox: Aabb,
}

/// Where the closest point of a path lies, relative to a pixel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    /// Gradient coordinate `t` in `[0, 4)`.
    pub t: f32,
    /// Distance from the pixel to the path.
    pub dist: f32,
}

impl Polyline {
    /// Flattens a chain of cubic segments. For closed paths the chain must end
    /// where it starts.
    pub fn from_cubics(cubics: &[Cubic], closed: bool) -> Polyline {
        let mut verts: Vec<[f64; 2]> = vec![cubics[0][0]];
        for c in cubics {
            let n = subdivisions(c);
            for i in 1..=n {
                let p = eval(c, i as f64 / n as f64);
                if p != *verts.last().unwrap() {
                    verts.push(p);
                }
            }
        }
        Self::from_vertices(&verts, closed)
    }

    /// Builds the polyline from its vertices. For closed paths the last vertex
    /// must equal the first.
    pub fn from_vertices(verts: &[[f64; 2]], closed: bool) -> Polyline {
        assert!(verts.len() >= 2);
        let mut segs = Vec::with_capacity(verts.len() - 1);
        let mut s = 0.0f64;
        let mut bbox = Aabb::EMPTY;
        for w in verts.windows(2) {
            let (a, b) = (w[0], w[1]);
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let len = dx.hypot(dy);
            let l2 = dx * dx + dy * dy;
            segs.push(Seg {
                ax: a[0] as f32,
                ay: a[1] as f32,
                dx: dx as f32,
                dy: dy as f32,
                inv_len2: if l2 > 0.0 { (1.0 / l2) as f32 } else { 0.0 },
                s0: s as f32,
                len: len as f32,
            });
            s += len;
            bbox.add(a[0] as f32, a[1] as f32);
        }
        let last = verts[verts.len() - 1];
        bbox.add(last[0] as f32, last[1] as f32);

        let unit = |sg: &Seg| {
            let l = sg.len.max(f32::MIN_POSITIVE);
            [sg.dx / l, sg.dy / l]
        };
        let n = segs.len();
        let vertex_tangent = (0..n)
            .map(|i| {
                let next = unit(&segs[i]);
                let prev = if i > 0 {
                    unit(&segs[i - 1])
                } else if closed {
                    unit(&segs[n - 1])
                } else {
                    next
                };
                let (x, y) = (prev[0] + next[0], prev[1] + next[1]);
                let l = x.hypot(y);
                if l > 1e-6 { [x / l, y / l] } else { next }
            })
            .collect();

        let chunks = (0..n)
            .step_by(CHUNK)
            .map(|first| {
                let end = (first + CHUNK).min(n);
                let mut b = Aabb::EMPTY;
                for sg in &segs[first..end] {
                    b.add(sg.ax, sg.ay);
                    b.add(sg.ax + sg.dx, sg.ay + sg.dy);
                }
                Chunk {
                    bbox: b,
                    px: segs[first].ax,
                    py: segs[first].ay,
                    first: first as u32,
                    end: end as u32,
                }
            })
            .collect();

        Polyline {
            closed,
            segs,
            vertex_tangent,
            chunks,
            length: s as f32,
            bbox,
        }
    }

    /// Finds the closest point among `cands` (segment indices) to `(px, py)`
    /// and maps it to `t` and a distance.
    #[inline]
    pub fn hit(&self, px: f32, py: f32, cands: &[u32]) -> Hit {
        let mut best = f32::INFINITY;
        let mut bi = 0usize;
        let mut bu = 0.0f32;
        for &i in cands {
            let sg = &self.segs[i as usize];
            let (vx, vy) = (px - sg.ax, py - sg.ay);
            let u = ((vx * sg.dx + vy * sg.dy) * sg.inv_len2).clamp(0.0, 1.0);
            let (ex, ey) = (vx - u * sg.dx, vy - u * sg.dy);
            let d2 = ex * ex + ey * ey;
            if d2 < best {
                best = d2;
                bi = i as usize;
                bu = u;
            }
        }
        self.classify(px, py, bi, bu, best.sqrt())
    }

    fn classify(&self, px: f32, py: f32, i: usize, u: f32, dist: f32) -> Hit {
        let n = self.segs.len();
        let sg = &self.segs[i];
        let inv_pi = std::f32::consts::FRAC_1_PI;

        if !self.closed && i == 0 && u <= 0.0 {
            // Start cap: from the right side (t = 0) around the back to the left (t = 1).
            let l = sg.len.max(f32::MIN_POSITIVE);
            let (tx, ty) = (sg.dx / l, sg.dy / l);
            let (vx, vy) = (px - sg.ax, py - sg.ay);
            let back = -(vx * tx + vy * ty);
            let right = vx * -ty + vy * tx;
            let t = (back.atan2(right) * inv_pi).clamp(0.0, 1.0);
            return Hit { t, dist };
        }
        if !self.closed && i == n - 1 && u >= 1.0 {
            // End cap: from the left side (t = 2) around the front to the right (t = 3).
            let l = sg.len.max(f32::MIN_POSITIVE);
            let (tx, ty) = (sg.dx / l, sg.dy / l);
            let (vx, vy) = (px - sg.ax - sg.dx, py - sg.ay - sg.dy);
            let fwd = vx * tx + vy * ty;
            let left = vx * ty - vy * tx;
            let t = 2.0 + (fwd.atan2(left) * inv_pi).clamp(0.0, 1.0);
            return Hit { t, dist };
        }

        // Along a side. Pick the tangent that decides left/right.
        let (tx, ty, cx, cy) = if u <= 0.0 {
            let tg = self.vertex_tangent[i];
            (tg[0], tg[1], sg.ax, sg.ay)
        } else if u >= 1.0 {
            let j = if i + 1 < n { i + 1 } else { 0 };
            let tg = self.vertex_tangent[j];
            (tg[0], tg[1], sg.ax + sg.dx, sg.ay + sg.dy)
        } else {
            (sg.dx, sg.dy, sg.ax, sg.ay)
        };
        // y points down: cross > 0 means the pixel is on the right.
        let cross = tx * (py - cy) - ty * (px - cx);
        let s = (sg.s0 + u * sg.len) / self.length.max(f32::MIN_POSITIVE);
        let s = s.clamp(0.0, 1.0);
        let t = if cross > 0.0 {
            // A tiny `s` can round `t` up to 4: that is 0 on an open path's
            // ring of `t`, and 3 on a closed path's right side.
            let t = 4.0 - s;
            if t < 4.0 {
                t
            } else if self.closed {
                3.0
            } else {
                0.0
            }
        } else {
            let t = 1.0 + s;
            if t >= 2.0 && self.closed { 1.0 } else { t }
        };
        Hit { t, dist }
    }

    /// Where gradient coordinate `t` sits: the point of the path it starts
    /// from and the unit direction it runs outward in, the inverse of
    /// [`Polyline::hit`]. `None` for a `t` a closed path has no side at.
    pub fn ray(&self, t: f32) -> Option<([f32; 2], [f32; 2])> {
        let n = self.segs.len();
        let unit = |sg: &Seg| {
            let l = sg.len.max(f32::MIN_POSITIVE);
            [sg.dx / l, sg.dy / l]
        };
        let pi = std::f32::consts::PI;
        if !(0.0..4.0).contains(&t) {
            return None;
        }
        if !self.closed && t < 1.0 {
            // Start cap: right (t = 0), back (0.5), left (1).
            let sg = &self.segs[0];
            let [tx, ty] = unit(sg);
            let (c, s) = ((t * pi).cos(), (t * pi).sin());
            return Some(([sg.ax, sg.ay], [-ty * c - tx * s, tx * c - ty * s]));
        }
        if !self.closed && (2.0..3.0).contains(&t) {
            // End cap: left (t = 2), ahead (2.5), right (3).
            let sg = &self.segs[n - 1];
            let [tx, ty] = unit(sg);
            let a = (t - 2.0) * pi;
            let (c, s) = (a.cos(), a.sin());
            return Some(([sg.ax + sg.dx, sg.ay + sg.dy], [ty * c + tx * s, -tx * c + ty * s]));
        }
        let (s, left) = match t {
            t if (1.0..2.0).contains(&t) => (t - 1.0, true),
            t if t >= 3.0 => (4.0 - t, false),
            _ => return None,
        };
        let at = s * self.length;
        let i = self.segs.partition_point(|sg| sg.s0 + sg.len < at).min(n - 1);
        let sg = &self.segs[i];
        let u = ((at - sg.s0) / sg.len.max(f32::MIN_POSITIVE)).clamp(0.0, 1.0);
        let [tx, ty] = unit(sg);
        let dir = if left { [ty, -tx] } else { [-ty, tx] };
        Some(([sg.ax + u * sg.dx, sg.ay + u * sg.dy], dir))
    }

    /// Twice the signed area enclosed by a closed polyline. With `y` pointing
    /// down, a positive area means the path runs clockwise on screen.
    pub fn signed_area2(&self) -> f64 {
        self.segs
            .iter()
            .map(|s| s.ax as f64 * s.dy as f64 - s.dx as f64 * s.ay as f64)
            .sum()
    }

    /// Whether a closed polyline is a simple loop: no two segments that are
    /// not neighbours touch, and no two neighbours fold back onto each other.
    /// Errs on the side of `false`.
    pub fn is_simple(&self) -> bool {
        let n = self.segs.len();
        if !self.closed || n < 3 {
            return false;
        }
        let ends = |s: &Seg| {
            let (ax, ay) = (s.ax as f64, s.ay as f64);
            ([ax, ay], [ax + s.dx as f64, ay + s.dy as f64])
        };
        // Neighbours share a vertex; they only fail by folding back.
        for i in 0..n {
            let (a, b) = (&self.segs[i], &self.segs[(i + 1) % n]);
            let cross = a.dx as f64 * b.dy as f64 - a.dy as f64 * b.dx as f64;
            let dot = a.dx as f64 * b.dx as f64 + a.dy as f64 * b.dy as f64;
            if dot < 0.0 && cross.abs() <= 1e-9 * (a.len as f64 * b.len as f64) {
                return false;
            }
        }
        // Sweep along x, testing each segment against those whose x ranges overlap.
        let range = |s: &Seg| {
            let (p, q) = ends(s);
            (p[0].min(q[0]), p[0].max(q[0]))
        };
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_by(|&i, &j| range(&self.segs[i]).0.total_cmp(&range(&self.segs[j]).0));
        let mut active: Vec<usize> = Vec::new();
        for &i in &order {
            let x0 = range(&self.segs[i]).0;
            active.retain(|&j| range(&self.segs[j]).1 >= x0);
            let (p1, p2) = ends(&self.segs[i]);
            for &j in &active {
                let adjacent = i.abs_diff(j) == 1 || i.abs_diff(j) == n - 1;
                if adjacent {
                    continue;
                }
                let (q1, q2) = ends(&self.segs[j]);
                if segments_touch(p1, p2, q1, q2) {
                    return false;
                }
            }
            active.push(i);
        }
        true
    }

    /// All segment indices whose chunk could hold the closest point for some
    /// pixel centre in `r`. Returns the indices and a lower bound on the
    /// distance from any point of `r` to the path.
    pub fn initial_candidates(&self, r: &Aabb, out: &mut Vec<u32>) -> f32 {
        out.clear();
        let mut upper = f32::INFINITY;
        for c in &self.chunks {
            upper = upper.min(max_corner_dist2(r, c.px, c.py));
        }
        let mut lower = f32::INFINITY;
        for c in &self.chunks {
            let d2 = r.dist2(&c.bbox);
            if d2 <= upper {
                lower = lower.min(d2);
                out.extend(c.first..c.end);
            }
        }
        lower.sqrt()
    }

    /// Keeps the segments from `cands` that could hold the closest point for
    /// some point of `r`. Returns a lower bound on the distance from `r` to the
    /// path.
    ///
    /// With `c` the distance from the centre of `r` to a segment and `h` the
    /// half-diagonal of `r`, every point of `r` is within `c + h` of that
    /// segment and at least `c - h` from it. So a segment can only be closest
    /// somewhere in `r` if `c ≤ min(c) + 2h`.
    pub fn filter_candidates(&self, r: &Aabb, cands: &[u32], out: &mut Vec<u32>) -> f32 {
        out.clear();
        let (cx, cy) = ((r.x0 + r.x1) * 0.5, (r.y0 + r.y1) * 0.5);
        let half_diag = 0.5 * (r.x1 - r.x0).hypot(r.y1 - r.y0);
        let mut min2 = f32::INFINITY;
        for &i in cands {
            min2 = min2.min(seg_dist2(&self.segs[i as usize], cx, cy));
        }
        let min = min2.sqrt();
        // Small slack for rounding.
        let limit = min + 2.0 * half_diag + 1e-3;
        let limit2 = limit * limit;
        for &i in cands {
            if seg_dist2(&self.segs[i as usize], cx, cy) <= limit2 {
                out.push(i);
            }
        }
        (min - half_diag).max(0.0)
    }
}

/// Whether two segments share at least one point.
fn segments_touch(p1: [f64; 2], p2: [f64; 2], q1: [f64; 2], q2: [f64; 2]) -> bool {
    let orient = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let within = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        c[0] >= a[0].min(b[0])
            && c[0] <= a[0].max(b[0])
            && c[1] >= a[1].min(b[1])
            && c[1] <= a[1].max(b[1])
    };
    let (d1, d2) = (orient(q1, q2, p1), orient(q1, q2, p2));
    let (d3, d4) = (orient(p1, p2, q1), orient(p1, p2, q2));
    if d1 * d2 < 0.0 && d3 * d4 < 0.0 {
        return true;
    }
    (d1 == 0.0 && within(q1, q2, p1))
        || (d2 == 0.0 && within(q1, q2, p2))
        || (d3 == 0.0 && within(p1, p2, q1))
        || (d4 == 0.0 && within(p1, p2, q2))
}

#[inline]
fn seg_dist2(sg: &Seg, px: f32, py: f32) -> f32 {
    let (vx, vy) = (px - sg.ax, py - sg.ay);
    let u = ((vx * sg.dx + vy * sg.dy) * sg.inv_len2).clamp(0.0, 1.0);
    let (ex, ey) = (vx - u * sg.dx, vy - u * sg.dy);
    ex * ex + ey * ey
}

fn max_corner_dist2(r: &Aabb, px: f32, py: f32) -> f32 {
    let dx = (px - r.x0).abs().max((px - r.x1).abs());
    let dy = (py - r.y0).abs().max((py - r.y1).abs());
    dx * dx + dy * dy
}

fn eval(c: &Cubic, t: f64) -> [f64; 2] {
    let mt = 1.0 - t;
    let (a, b, cc, d) = (mt * mt * mt, 3.0 * mt * mt * t, 3.0 * mt * t * t, t * t * t);
    [
        a * c[0][0] + b * c[1][0] + cc * c[2][0] + d * c[3][0],
        a * c[0][1] + b * c[1][1] + cc * c[2][1] + d * c[3][1],
    ]
}

/// Number of uniform subdivisions keeping the flattening error within
/// tolerance (Wang's formula).
fn subdivisions(c: &Cubic) -> usize {
    let dd = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
        let x = p[0] - 2.0 * q[0] + r[0];
        let y = p[1] - 2.0 * q[1] + r[1];
        x.hypot(y)
    };
    let m = dd(c[0], c[1], c[2]).max(dd(c[1], c[2], c[3]));
    let n = (0.75 * m / FLATTEN_TOLERANCE).sqrt().ceil();
    (n as usize).clamp(1, 100_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(p: &Polyline) -> Vec<u32> {
        (0..p.segs.len() as u32).collect()
    }

    fn close(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-4
    }

    /// Horizontal line from (0,0) to (10,0); y down, so +y is the right side.
    fn line() -> Polyline {
        Polyline::from_vertices(&[[0.0, 0.0], [4.0, 0.0], [10.0, 0.0]], false)
    }

    #[test]
    fn sides_by_arc_length() {
        let p = line();
        let c = all(&p);
        let h = p.hit(5.0, -2.0, &c);
        assert!(close(h.t, 1.5) && close(h.dist, 2.0), "{h:?}");
        let h = p.hit(5.0, 3.0, &c);
        assert!(close(h.t, 3.5) && close(h.dist, 3.0), "{h:?}");
        let h = p.hit(2.0, -1.0, &c);
        assert!(close(h.t, 1.2), "{h:?}");
        let h = p.hit(2.0, 1.0, &c);
        assert!(close(h.t, 3.8), "{h:?}");
    }

    #[test]
    fn right_side_wraps_to_zero_on_open_paths() {
        let p = line();
        // Just past the start on the right: `4 - s` rounds to 4, which is
        // the right side's start (0), not its end (3).
        let h = p.hit(1e-6, 1.0, &all(&p));
        assert_eq!(h.t, 0.0, "{h:?}");
    }

    #[test]
    fn caps_linear_in_angle() {
        let p = line();
        let c = all(&p);
        // Straight behind the start: half way round the start cap.
        let h = p.hit(-3.0, 0.0, &c);
        assert!(close(h.t, 0.5) && close(h.dist, 3.0), "{h:?}");
        // 45° from the right side towards the back.
        let h = p.hit(-1.0, 1.0, &c);
        assert!(close(h.t, 0.25), "{h:?}");
        let h = p.hit(-1.0, -1.0, &c);
        assert!(close(h.t, 0.75), "{h:?}");
        // End cap.
        let h = p.hit(13.0, 0.0, &c);
        assert!(close(h.t, 2.5), "{h:?}");
        let h = p.hit(11.0, -1.0, &c);
        assert!(close(h.t, 2.25), "{h:?}");
        let h = p.hit(11.0, 1.0, &c);
        assert!(close(h.t, 2.75), "{h:?}");
    }

    #[test]
    fn rays_invert_hits() {
        let p = line();
        let c = all(&p);
        let (o, d) = p.ray(1.5).unwrap();
        assert!(close(o[0], 5.0) && close(o[1], 0.0) && close(d[0], 0.0) && close(d[1], -1.0), "{o:?} {d:?}");
        let (o, d) = p.ray(0.5).unwrap();
        assert!(close(o[0], 0.0) && close(d[0], -1.0) && close(d[1], 0.0), "{o:?} {d:?}");
        let (o, d) = p.ray(2.5).unwrap();
        assert!(close(o[0], 10.0) && close(d[0], 1.0) && close(d[1], 0.0), "{o:?} {d:?}");
        for t in [0.1, 0.25, 0.9, 1.2, 1.8, 2.1, 2.75, 3.2, 3.9] {
            let (o, d) = p.ray(t).unwrap();
            let h = p.hit(o[0] + 3.0 * d[0], o[1] + 3.0 * d[1], &c);
            assert!(close(h.t, t) && close(h.dist, 3.0), "t {t}: {h:?}");
        }
        let sq = Polyline::from_vertices(&[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 0.0]], true);
        assert!(sq.ray(0.5).is_none() && sq.ray(2.5).is_none() && sq.ray(4.0).is_none());
        assert!(sq.ray(1.5).is_some() && sq.ray(3.5).is_some());
    }

    #[test]
    fn closed_sides_wrap() {
        // Square, clockwise on screen (y down): (0,0) → (10,0) → (10,10) → (0,10).
        let p = Polyline::from_vertices(
            &[
                [0.0, 0.0],
                [10.0, 0.0],
                [10.0, 10.0],
                [0.0, 10.0],
                [0.0, 0.0],
            ],
            true,
        );
        let c = all(&p);
        // Inside is on the right when going clockwise on screen.
        let h = p.hit(5.0, 1.0, &c);
        assert!(close(h.t, 4.0 - 0.125), "{h:?}");
        let h = p.hit(5.0, -1.0, &c);
        assert!(close(h.t, 1.125), "{h:?}");
        // Outside, near the start corner: the closest point is the start vertex.
        let h = p.hit(-1.0, -1.0, &c);
        assert!(close(h.t, 1.0), "{h:?}");
        // Inside, near the end of the loop: the right side runs backwards.
        let h = p.hit(0.5, 2.0, &c);
        assert!(close(h.t, 3.05), "{h:?}");
    }

    #[test]
    fn orientation_and_simplicity() {
        let sq = [
            [0.0, 0.0],
            [10.0, 0.0],
            [10.0, 10.0],
            [0.0, 10.0],
            [0.0, 0.0],
        ];
        let p = Polyline::from_vertices(&sq, true);
        assert!(p.signed_area2() > 0.0 && p.is_simple());
        let rev: Vec<_> = sq.iter().rev().copied().collect();
        let p = Polyline::from_vertices(&rev, true);
        assert!(p.signed_area2() < 0.0 && p.is_simple());
        // A figure 8 (bow tie) crosses itself.
        let bow = [
            [0.0, 0.0],
            [10.0, 10.0],
            [10.0, 0.0],
            [0.0, 10.0],
            [0.0, 0.0],
        ];
        assert!(!Polyline::from_vertices(&bow, true).is_simple());
        // A curve whose control polygon is simple can still cross itself.
        let cubics = crate::hobby::hobby(
            &[[0.0, 0.0], [100.0, 100.0], [100.0, 0.0], [0.0, 100.0]],
            true,
        );
        assert!(!Polyline::from_cubics(&cubics, true).is_simple());
        let cubics = crate::hobby::hobby(
            &[[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]],
            true,
        );
        assert!(Polyline::from_cubics(&cubics, true).is_simple());
    }

    #[test]
    fn culling_keeps_the_closest_segment() {
        let cubics = crate::hobby::hobby(
            &[[10.0, 10.0], [200.0, 40.0], [120.0, 220.0], [30.0, 90.0]],
            true,
        );
        let p = Polyline::from_cubics(&cubics, true);
        let everything = all(&p);
        let mut c0 = Vec::new();
        let mut c1 = Vec::new();
        for by in 0..8 {
            for bx in 0..8 {
                let r = Aabb {
                    x0: bx as f32 * 32.0 + 0.5,
                    y0: by as f32 * 32.0 + 0.5,
                    x1: bx as f32 * 32.0 + 31.5,
                    y1: by as f32 * 32.0 + 31.5,
                };
                p.initial_candidates(&r, &mut c0);
                p.filter_candidates(&r, &c0, &mut c1);
                for y in 0..32 {
                    for x in 0..32 {
                        let (px, py) = (r.x0 + x as f32, r.y0 + y as f32);
                        let a = p.hit(px, py, &everything);
                        let b = p.hit(px, py, &c1);
                        assert!((a.dist - b.dist).abs() < 1e-3, "{a:?} {b:?}");
                    }
                }
            }
        }
    }
}

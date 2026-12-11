//! Metal GPU frame-time attribution (migrated from `sdk/platform/native/skia/metal.mm`).
//!
//! Pure interval union and per-frame attribution logic, shared between the
//! live Metal command-queue instrument and `ys_gpu_time_replay`.

use std::sync::Mutex;

/// One Skia command buffer's GPU span, with the CPU time it was created
/// (host clock seconds throughout).
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct SkiaSpan {
    pub created: f64,
    pub start: f64,
    pub end: f64,
}

/// Thread-safe collector fed by Metal command-buffer completed handlers.
#[derive(Default)]
pub struct GpuSpanLog {
    spans: Mutex<Vec<SkiaSpan>>,
}

impl GpuSpanLog {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&self, span: SkiaSpan) {
        let mut guard = self.spans.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 4096 {
            guard.drain(0..1024);
        }
        guard.push(span);
    }

    pub fn drain_into(&self, attribution: &mut GpuAttribution) {
        let mut guard = self.spans.lock().unwrap_or_else(|e| e.into_inner());
        for span in guard.drain(..) {
            attribution.add(span);
        }
    }
}

/// What `poll()` / `ys_host_gpu_frames` reports per frame, in ms.
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct GpuFrameTiming {
    pub frame: u32,
    pub frame_ms: f64,
    pub busy_ms: f64,
    pub idle_gap_ms: f64,
    pub tail_ms: f64,
    pub buffers: u32,
    pub late_spans: u32,
}

#[inline]
fn cpp_min(a: f64, b: f64) -> f64 {
    if b < a { b } else { a }
}

#[inline]
fn cpp_max(a: f64, b: f64) -> f64 {
    if a < b { b } else { a }
}

pub fn union_length(mut spans: Vec<(f64, f64)>) -> f64 {
    spans.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut total = 0.0_f64;
    let mut from = 0.0_f64;
    let mut to = 0.0_f64;
    let mut open = false;
    for (start, end) in spans {
        if end <= start {
            continue;
        }
        if !open || start > to {
            if open {
                total += to - from;
            }
            from = start;
            to = end;
            open = true;
        } else {
            to = cpp_max(to, end);
        }
    }
    if open { total + (to - from) } else { total }
}

/// Assigns Skia's command-buffer spans to presented frames, host-clock seconds
/// in, ms out.
#[derive(Default)]
pub struct GpuAttribution {
    spans: Vec<SkiaSpan>,
    last_committed: f64,
    last_busy_end: f64,
    pub trace: bool,
}

impl GpuAttribution {
    pub fn add(&mut self, span: SkiaSpan) {
        if self.spans.len() >= 4096 {
            self.spans.drain(0..1024);
        }
        self.spans.push(span);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn measure(
        &mut self,
        frame: u32,
        marker_start: f64,
        marker_end: f64,
        present_start: f64,
        present_end: f64,
        flushed: f64,
        committed: f64,
    ) -> Option<GpuFrameTiming> {
        if present_end.is_nan() || present_end <= 0.0 {
            return None;
        }
        let mut inside: Vec<(f64, f64)> = Vec::new();
        let mut late: Vec<(f64, f64)> = Vec::new();
        for span in &self.spans {
            if span.created < committed {
                if span.created >= self.last_committed {
                    inside.push((span.start, span.end));
                } else {
                    late.push((span.start, span.end));
                }
            }
        }
        let mut begin = marker_start;
        for &(start, _) in &inside {
            begin = cpp_min(begin, start);
        }
        begin = cpp_max(begin, self.last_busy_end);
        if !(begin > 0.0 && present_end >= begin) {
            return None;
        }
        self.spans.retain(|span| {
            span.created.is_nan() || committed.is_nan() || span.created >= committed
        });
        self.last_committed = committed;
        let mut busy_end = present_end;
        for &(_, end) in &inside {
            busy_end = cpp_max(busy_end, end);
        }
        self.last_busy_end = busy_end;
        let buffers = inside.len() as u32;
        if self.trace && (buffers == 0 || !late.is_empty() || marker_start > begin) {
            eprintln!(
                "[native-gpu-time] frame={} buffers={} late={} marker {:+.3}..{:+.3}ms present {:+.3}..{:+.3}ms flushed {:+.3}ms (from the window's start)",
                frame,
                buffers,
                late.len(),
                (marker_start - begin) * 1000.0,
                (marker_end - begin) * 1000.0,
                (present_start - begin) * 1000.0,
                (present_end - begin) * 1000.0,
                (flushed - begin) * 1000.0
            );
        }
        inside.push((present_start, present_end));
        for span in &mut inside {
            span.0 = cpp_max(span.0, begin);
        }
        let window_busy = union_length(inside.clone());
        let mut late_busy = 0.0_f64;
        if !late.is_empty() {
            let mut all = inside;
            all.extend_from_slice(&late);
            late_busy = union_length(all) - window_busy;
        }
        Some(GpuFrameTiming {
            frame,
            frame_ms: (present_end - begin) * 1000.0,
            busy_ms: (window_busy + late_busy) * 1000.0,
            idle_gap_ms: cpp_max(0.0, (present_end - begin) - window_busy) * 1000.0,
            tail_ms: cpp_max(0.0, present_end - cpp_max(begin, flushed)) * 1000.0,
            buffers,
            late_spans: late.len() as u32,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn union_length_merges_overlapping_and_ignores_degenerate_spans() {
        let len = union_length(vec![
            (5.0, 5.0),
            (4.0, 3.0),
            (1.0, 3.0),
            (2.0, 4.0),
            (6.0, 7.5),
        ]);
        assert!((len - 4.5).abs() < 1e-12);
    }

    #[test]
    fn attribution_clips_queue_wait_and_counts_late_spans_without_loss() {
        let mut attr = GpuAttribution::default();
        // Frame 1: created at t=1.0, marker at 1.0..1.001, present at 1.008..1.010, committed at 1.005.
        attr.add(SkiaSpan {
            created: 1.001,
            start: 1.002,
            end: 1.005,
        });
        let f1 = attr
            .measure(1, 1.000, 1.001, 1.008, 1.010, 1.004, 1.005)
            .expect("frame 1 measured");
        assert_eq!(f1.frame, 1);
        assert_eq!(f1.buffers, 1);
        assert_eq!(f1.late_spans, 0);
        assert!((f1.frame_ms - 10.0).abs() < 1e-9);
        assert!((f1.busy_ms - 5.0).abs() < 1e-9);
        assert!((f1.idle_gap_ms - 5.0).abs() < 1e-9);
        assert!((f1.tail_ms - 6.0).abs() < 1e-9);

        // Late span from frame 1 (created before 1.005) arrives before frame 2 is measured.
        attr.add(SkiaSpan {
            created: 1.003,
            start: 1.005,
            end: 1.007,
        });
        // Frame 2's own buffer starts before frame 1's busy end (1.010) due to queueing.
        attr.add(SkiaSpan {
            created: 1.009,
            start: 1.009,
            end: 1.013,
        });
        let f2 = attr
            .measure(2, 1.008, 1.009, 1.014, 1.016, 1.012, 1.013)
            .expect("frame 2 measured");
        assert_eq!(f2.frame, 2);
        assert_eq!(f2.buffers, 1);
        assert_eq!(f2.late_spans, 1);
        // Window starts at last_busy_end = 1.010, ends at 1.016 => 6ms.
        assert!((f2.frame_ms - 6.0).abs() < 1e-9);
        // Window busy: [1.010..1.013] U [1.014..1.016] = 5ms; late: [1.005..1.007] = 2ms => 7ms.
        assert!((f2.busy_ms - 7.0).abs() < 1e-9);
        assert!((f2.idle_gap_ms - 1.0).abs() < 1e-9);
    }

    #[test]
    fn refused_frame_preserves_spans_for_next_measured_frame() {
        let mut attr = GpuAttribution::default();
        attr.add(SkiaSpan {
            created: 1.0,
            start: 1.1,
            end: 1.2,
        });
        // Marker start 0 => refused.
        assert!(attr.measure(1, 0.0, 0.0, 1.3, 1.4, 1.2, 1.25).is_none());
        let f2 = attr
            .measure(2, 1.05, 1.06, 1.5, 1.6, 1.45, 1.48)
            .expect("frame 2 consumes preserved span as inside");
        assert_eq!(f2.buffers, 1);
        assert_eq!(f2.late_spans, 0);
    }
}

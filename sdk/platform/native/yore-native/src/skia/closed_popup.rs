//! What a window was sent and the app has not read when the window closes.

/// Whether an event stays in the app's queue as the window `gone` closes. The
/// others of that window go with it. The keys and text sent to a popup are those
/// of `heir`, the window it belongs to, which has the keyboard back: without the
/// release of the key that closed the popup, that key would count as held there,
/// and the text after it would go nowhere (`native-window-host.ts`).
pub(crate) fn stays(values: &mut [f64; 16], gone: u32, heir: Option<u32>) -> bool {
    if values[15] != f64::from(gone) {
        return true;
    }
    // 6 and 7 are a key down and up, 8 text, 9 text being composed (`abi.ts`).
    let typed = (6.0..=9.0).contains(&values[0]);
    match heir {
        Some(heir) if typed => {
            values[15] = f64::from(heir);
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The kinds and windows left of `sent` once `gone` closes.
    fn left(sent: &[(u32, u32)], gone: u32, heir: Option<u32>) -> Vec<(u32, u32)> {
        let mut queue: Vec<[f64; 16]> = sent
            .iter()
            .map(|&(kind, window)| {
                let mut values = [0.0; 16];
                values[0] = f64::from(kind);
                values[15] = f64::from(window);
                values
            })
            .collect();
        queue.retain_mut(|values| stays(values, gone, heir));
        queue
            .iter()
            .map(|values| (values[0] as u32, values[15] as u32))
            .collect()
    }

    #[test]
    fn a_popups_keys_and_text_go_to_its_window_in_their_order() {
        let sent = [
            (3, 5),
            (6, 5),
            (28, 2),
            (7, 5),
            (9, 5),
            (10, 5),
            (8, 5),
            (6, 2),
        ];
        let kept = [(6, 2), (28, 2), (7, 2), (9, 2), (8, 2), (6, 2)];
        assert_eq!(left(&sent, 5, Some(2)), kept);
    }

    #[test]
    fn a_window_that_is_no_popup_takes_all_of_its_events_with_it() {
        let sent = [(6, 5), (7, 5), (8, 5), (7, 2), (37, 0)];
        assert_eq!(left(&sent, 5, None), [(7, 2), (37, 0)]);
    }
}

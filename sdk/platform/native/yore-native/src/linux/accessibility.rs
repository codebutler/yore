//! What a screen reader is told of a window, over AT-SPI: the tree that the
//! interface publishes (`accessibility-tree.ts`) and, in the field with the
//! keyboard, its text and caret (`text-accessibility.ts`). AccessKit speaks the
//! protocol; this turns the one into the other and adds nothing to it.
//!
//! Nothing is made or sent while no reader is on. AccessKit hears from the
//! session's `org.a11y.Status` whether one is, on a thread of its own, and the
//! interface asks for that (`Reader::wanted`) before it builds a tree. What the
//! reader asks for comes on that thread too: it is kept for the main thread,
//! which `Signal` wakes.
//!
//! A password field says that it is one. Its text, and how long that is, stay
//! here.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, Once};

use accesskit::{
    Action, ActionData, ActionHandler, ActionRequest, ActivationHandler, DeactivationHandler, Live,
    Node, NodeId, Rect, Role, TextPosition, TextSelection, Toggled, TreeId, TreeInfo, TreeUpdate,
};
use accesskit_unix::Adapter;
use serde::Deserialize;
use unicode_segmentation::UnicodeSegmentation;

/// The whole window's node: no widget has this number.
const WINDOW: NodeId = NodeId(0);
/// The first number of a field's lines, above those of all widgets.
const LINES: u64 = 1 << 63;
const LINES_BITS: u32 = 24;
/// AccessKit counts the characters of one run in a byte.
const LONGEST_RUN: usize = 255;

/// One root the window shows, as `accessibility-tree.ts` writes it.
#[derive(Deserialize)]
struct Root {
    root: u32,
    nodes: Vec<Item>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Item {
    id: u32,
    role: String,
    name: String,
    description: Option<String>,
    value: Option<String>,
    value_min: Option<f64>,
    value_max: Option<f64>,
    level: Option<usize>,
    frame: Option<[f64; 4]>,
    focused: bool,
    disabled: bool,
    busy: bool,
    checked: Option<bool>,
    selected: Option<bool>,
    expanded: Option<bool>,
    pressed: Option<bool>,
    read_only: bool,
    protected: bool,
    editor: bool,
    live: Option<String>,
    /// The element the keyboard acts on.
    reading: bool,
    children: Vec<Item>,
}

/// The field with the keyboard, as `text-accessibility.ts` writes it. Places
/// in it are counted in UTF-16.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Text {
    lines: Option<Vec<[u32; 2]>>,
    token: f64,
    revision: f64,
    text: String,
    anchor: u32,
    focus: u32,
    protected: bool,
}

/// What a reader asked for, for the interface to do (`Event`'s first five
/// values, and its text).
#[derive(Debug, PartialEq)]
pub struct Request {
    pub values: [f64; 5],
    pub text: String,
}

/// Wakes the main thread's wait: readable while something is kept for it.
pub struct Signal(OwnedFd);

impl Signal {
    pub fn new() -> Result<Arc<Self>, String> {
        let raw = unsafe { libc::eventfd(0, libc::EFD_CLOEXEC | libc::EFD_NONBLOCK) };
        if raw < 0 {
            return Err(format!("eventfd: {}", std::io::Error::last_os_error()));
        }
        Ok(Arc::new(Self(unsafe { OwnedFd::from_raw_fd(raw) })))
    }

    pub fn descriptor(&self) -> RawFd {
        self.0.as_raw_fd()
    }

    fn raise(&self) {
        let one = 1u64;
        unsafe { libc::write(self.0.as_raw_fd(), (&raw const one).cast(), 8) };
    }

    /// Whether it was raised since.
    pub fn take(&self) -> bool {
        let mut raised = 0u64;
        unsafe { libc::read(self.0.as_raw_fd(), (&raw mut raised).cast(), 8) == 8 }
    }
}

struct Shared {
    signal: Arc<Signal>,
    /// 0 while there is no reader, else which one since the start.
    reader: AtomicI32,
    begun: AtomicI32,
    requests: Mutex<Vec<ActionRequest>>,
}

struct Begins(Arc<Shared>);

impl ActivationHandler for Begins {
    /// The tree is the main thread's: it sends one as soon as it is awake.
    fn request_initial_tree(&mut self) -> Option<TreeUpdate> {
        let next = (self.0.begun.load(Ordering::Relaxed) % i32::MAX) + 1;
        self.0.begun.store(next, Ordering::Relaxed);
        self.0.reader.store(next, Ordering::Release);
        self.0.signal.raise();
        None
    }
}

struct Ends(Arc<Shared>);

impl DeactivationHandler for Ends {
    fn deactivate_accessibility(&mut self) {
        self.0.reader.store(0, Ordering::Release);
        self.0.signal.raise();
    }
}

/// How many requests wait for the main thread. Any program on the bus may ask,
/// as fast as it likes; a person's reader never has this many waiting.
const MOST_WAITING: usize = 64;

struct Asks(Arc<Shared>);

impl ActionHandler for Asks {
    fn do_action(&mut self, request: ActionRequest) {
        if let Ok(mut requests) = self.0.requests.lock() {
            if requests.len() >= MOST_WAITING {
                static SAID: Once = Once::new();
                SAID.call_once(|| {
                    eprintln!("[a11y] {MOST_WAITING} requests wait for a window: more are dropped");
                });
                return;
            }
            requests.push(request);
        }
        self.0.signal.raise();
    }
}

/// One window, to the readers.
pub struct Reader {
    shared: Arc<Shared>,
    adapter: Adapter,
    roots: Vec<Root>,
    text: Option<Text>,
    /// The reader the tree was published for: another one is told nothing of
    /// it, which may be from before the screen was locked.
    meant_for: i32,
    /// It is not told yet.
    stale: bool,
    focused: bool,
    places: Places,
}

impl Reader {
    pub fn new(signal: &Arc<Signal>) -> Self {
        let shared = Arc::new(Shared {
            signal: Arc::clone(signal),
            reader: AtomicI32::new(0),
            begun: AtomicI32::new(0),
            requests: Mutex::new(Vec::new()),
        });
        Self {
            adapter: Adapter::new(
                Begins(Arc::clone(&shared)),
                Asks(Arc::clone(&shared)),
                Ends(Arc::clone(&shared)),
            ),
            shared,
            roots: Vec::new(),
            text: None,
            meant_for: 0,
            stale: false,
            focused: false,
            places: Places::default(),
        }
    }

    pub fn wanted(&self) -> i32 {
        self.shared.reader.load(Ordering::Acquire)
    }

    pub fn publish_tree(&mut self, json: &[u8]) -> Result<(), String> {
        self.roots = if json.is_empty() {
            Vec::new()
        } else {
            serde_json::from_slice(json).map_err(|error| format!("accessibility tree: {error}"))?
        };
        self.meant_for = self.wanted();
        self.changed();
        Ok(())
    }

    pub fn publish_text(&mut self, json: &[u8]) -> Result<(), String> {
        self.text = if json.is_empty() {
            None
        } else {
            let text: Text = serde_json::from_slice(json)
                .map_err(|error| format!("accessible text: {error}"))?;
            Some(text).filter(|text| !text.protected)
        };
        self.changed();
        Ok(())
    }

    /// The tree and the text come one after the other, and are told together,
    /// the next time the main thread is awake: at once.
    fn changed(&mut self) {
        self.stale = true;
        self.shared.signal.raise();
    }

    /// Tells the reader what changed. `desktop` is a window that shows many.
    pub fn tell(&mut self, focused: bool, desktop: bool) {
        let reader = self.wanted();
        if reader == 0 {
            self.roots.clear();
            self.text = None;
            self.places = Places::default();
            self.meant_for = 0;
            self.stale = false;
            return;
        }
        // One with nothing in it takes back what was told.
        if self.stale && self.meant_for == reader {
            self.stale = false;
            let (update, places) = update(&self.roots, self.text.as_ref(), desktop);
            self.places = places;
            self.adapter.update_if_active(|| update);
        }
        if self.focused != focused {
            self.focused = focused;
            self.adapter.update_window_focus_state(focused);
        }
    }

    /// What was asked for since, in the interface's terms.
    pub fn requests(&mut self) -> Vec<Request> {
        let asked = match self.shared.requests.lock() {
            Ok(mut requests) => std::mem::take(&mut *requests),
            Err(_) => return Vec::new(),
        };
        asked
            .iter()
            .filter_map(|request| self.places.request(request))
            .collect()
    }
}

/// Where the nodes of the last tree came from.
#[derive(Default)]
struct Places {
    /// The root and number of each widget.
    widgets: HashMap<NodeId, [u32; 2]>,
    /// The field with the keyboard: which it is, what was published of it, and
    /// its runs with where each character of them begins.
    field: Option<NodeId>,
    lease: [f64; 2],
    runs: Vec<(NodeId, Vec<u32>)>,
}

impl Places {
    fn offset(&self, position: &TextPosition) -> Option<f64> {
        let (_, starts) = self.runs.iter().find(|(id, _)| *id == position.node)?;
        starts.get(position.character_index).copied().map(f64::from)
    }

    fn request(&self, request: &ActionRequest) -> Option<Request> {
        let plain = |values| {
            Some(Request {
                values,
                text: String::new(),
            })
        };
        let is_field = self.field == Some(request.target_node);
        let [token, revision] = self.lease;
        match (request.action, &request.data) {
            (Action::Click | Action::Focus, _) => {
                let [root, widget] = self.widgets.get(&request.target_node)?.map(f64::from);
                let kind = if request.action == Action::Click {
                    20.0
                } else {
                    21.0
                };
                plain([kind, root, widget, 0.0, 0.0])
            }
            (Action::SetTextSelection, Some(ActionData::SetTextSelection(selection)))
                if is_field =>
            {
                let anchor = self.offset(&selection.anchor)?;
                plain([
                    17.0,
                    token,
                    revision,
                    anchor,
                    self.offset(&selection.focus)?,
                ])
            }
            (Action::ReplaceSelectedText, Some(ActionData::Value(text))) if is_field => {
                Some(Request {
                    values: [18.0, token, revision, 0.0, 0.0],
                    text: text.to_string(),
                })
            }
            _ => None,
        }
    }
}

fn role(item: &Item) -> Role {
    match item.role.as_str() {
        "window" => Role::Window,
        "dialog" => Role::Dialog,
        "button" => Role::Button,
        "link" => Role::Link,
        "checkbox" => Role::CheckBox,
        "radio" => Role::RadioButton,
        "radiogroup" => Role::RadioGroup,
        "textbox" | "textarea" if item.protected => Role::PasswordInput,
        "textbox" => Role::TextInput,
        "textarea" => Role::MultilineTextInput,
        "slider" => Role::Slider,
        "progressbar" => Role::ProgressIndicator,
        "image" => Role::Image,
        "separator" => Role::Splitter,
        "statictext" => Role::Label,
        "heading" => Role::Heading,
        "list" => Role::List,
        "listitem" => Role::ListItem,
        "listbox" => Role::ListBox,
        "option" => Role::ListBoxOption,
        "tree" => Role::Tree,
        "treeitem" => Role::TreeItem,
        "table" => Role::Table,
        "rowgroup" => Role::RowGroup,
        "row" => Role::Row,
        "cell" => Role::Cell,
        "columnheader" => Role::ColumnHeader,
        "grid" => Role::Grid,
        "gridcell" => Role::GridCell,
        "menu" => Role::Menu,
        "menuitem" if item.checked.is_some() => Role::MenuItemCheckBox,
        "menuitem" => Role::MenuItem,
        "tab" => Role::Tab,
        "tablist" => Role::TabList,
        "tabpanel" => Role::TabPanel,
        "toolbar" => Role::Toolbar,
        "navigation" => Role::Navigation,
        "search" => Role::Search,
        "status" => Role::Status,
        "tooltip" => Role::Tooltip,
        _ => Role::Group,
    }
}

/// What a press does something to, as far as its role says.
fn takes_press(role: Role) -> bool {
    matches!(
        role,
        Role::Button
            | Role::Link
            | Role::CheckBox
            | Role::RadioButton
            | Role::ListBoxOption
            | Role::ListItem
            | Role::TreeItem
            | Role::Row
            | Role::GridCell
            | Role::MenuItem
            | Role::MenuItemCheckBox
            | Role::Tab
            | Role::ColumnHeader
    )
}

fn takes_focus(role: Role) -> bool {
    takes_press(role)
        || matches!(
            role,
            Role::TextInput
                | Role::MultilineTextInput
                | Role::PasswordInput
                | Role::Slider
                | Role::ListBox
                | Role::Tree
                | Role::Table
                | Role::Grid
        )
}

struct Run {
    text: String,
    /// Bytes of each character, and where each begins in the text; one more
    /// start than characters.
    lengths: Vec<u8>,
    starts: Vec<u32>,
    words: Vec<u8>,
    /// It goes on on the same line.
    continues: bool,
}

/// `text` in lines, each at most `LONGEST_RUN` characters to a run: as they
/// are drawn if `lines` says so, else as they are written.
fn runs<'t>(text: &'t str, lines: Option<&[[u32; 2]]>) -> Vec<Run> {
    let mut breaks: BTreeSet<u32> = lines
        .unwrap_or_default()
        .iter()
        .map(|line| line[0])
        .collect();
    let mut at = 0u32;
    let mut characters: Vec<(u32, &str)> = Vec::new();
    let mut add = |piece: &'t str| {
        characters.push((at, piece));
        at += str::encode_utf16(piece).count() as u32;
        if piece.ends_with('\n') {
            breaks.insert(at);
        }
    };
    for piece in text.graphemes(true) {
        if piece.len() > usize::from(u8::MAX) {
            for (from, single) in piece.char_indices() {
                add(&piece[from..from + single.len_utf8()]);
            }
        } else {
            add(piece);
        }
    }
    let empty = |start| Run {
        text: String::new(),
        lengths: Vec::new(),
        starts: vec![start],
        words: Vec::new(),
        continues: false,
    };
    let mut breaks = breaks.into_iter().filter(|&start| start > 0).peekable();
    let mut runs = vec![empty(0)];
    for (start, piece) in characters {
        let mut is_new = false;
        while breaks.next_if(|&line| line <= start).is_some() {
            is_new = true;
        }
        if let Some(run) = runs.last_mut()
            && !is_new
            && run.lengths.len() == LONGEST_RUN
        {
            run.continues = true;
            is_new = true;
        }
        if is_new {
            runs.push(empty(start));
        }
        if let Some(run) = runs.last_mut() {
            run.text.push_str(piece);
            run.lengths.push(piece.len() as u8);
            run.starts
                .push(start + str::encode_utf16(piece).count() as u32);
        }
    }
    // A last line with nothing on it yet.
    if breaks.any(|line| line == at) && text.ends_with('\n') {
        runs.push(empty(at));
    }
    for run in &mut runs {
        let mut byte = 0;
        let mut character = 0;
        for (from, word) in run.text.split_word_bound_indices() {
            if word.starts_with(char::is_whitespace) {
                continue;
            }
            while byte < from && character < run.lengths.len() {
                byte += usize::from(run.lengths[character]);
                character += 1;
            }
            if byte == from {
                run.words.push(character as u8);
            }
        }
    }
    runs
}

/// The run and the character in it at `offset`: at the end of a line, the
/// beginning of the next one.
fn position(runs: &[Run], ids: &[NodeId], offset: u32) -> TextPosition {
    let line = runs
        .partition_point(|run| run.starts[0] <= offset)
        .saturating_sub(1);
    TextPosition {
        node: ids[line],
        character_index: runs[line]
            .starts
            .partition_point(|&start| start < offset)
            .min(runs[line].lengths.len()),
    }
}

struct Building<'a> {
    nodes: Vec<(NodeId, Node)>,
    seen: HashSet<NodeId>,
    places: Places,
    text: Option<&'a Text>,
    reading: Option<NodeId>,
}

impl Building<'_> {
    fn children(&mut self, root: u32, items: &[Item]) -> Vec<NodeId> {
        items
            .iter()
            .filter_map(|item| self.add(root, item))
            .collect()
    }

    /// AccessKit ends the program over a node that is there twice.
    fn add(&mut self, root: u32, item: &Item) -> Option<NodeId> {
        let id = NodeId(u64::from(item.id));
        if id == WINDOW || !self.seen.insert(id) {
            return None;
        }
        let role = role(item);
        let mut node = Node::new(role);
        self.places.widgets.insert(id, [root, item.id]);
        if item.reading {
            self.reading = Some(id);
        }
        if role == Role::Label {
            node.set_value(item.name.as_str());
        } else if !item.name.is_empty() {
            node.set_label(item.name.as_str());
        }
        if let Some(description) = &item.description {
            node.set_description(description.as_str());
        }
        if let Some([left, top, width, height]) = item.frame {
            node.set_bounds(Rect {
                x0: left,
                y0: top,
                x1: left + width,
                y1: top + height,
            });
        }
        if let Some(level) = item.level {
            node.set_level(level);
        }
        if item.disabled {
            node.set_disabled();
        }
        if item.busy {
            node.set_busy();
        }
        if item.read_only {
            node.set_read_only();
        }
        if let Some(selected) = item.selected {
            node.set_selected(selected);
        }
        if let Some(expanded) = item.expanded {
            node.set_expanded(expanded);
        }
        if let Some(on) = item.checked.or(item.pressed) {
            node.set_toggled(if on { Toggled::True } else { Toggled::False });
        }
        match item.live.as_deref() {
            Some("assertive") => node.set_live(Live::Assertive),
            Some(_) => node.set_live(Live::Polite),
            None => {}
        }
        if takes_press(role) {
            node.add_action(Action::Click);
        }
        if takes_focus(role) {
            node.add_action(Action::Focus);
        }
        let children = match role {
            Role::PasswordInput => Vec::new(),
            Role::TextInput | Role::MultilineTextInput => self.lines(id, item, &mut node),
            _ => {
                self.number(item, &mut node);
                self.children(root, &item.children)
            }
        };
        node.set_children(children);
        self.nodes.push((id, node));
        Some(id)
    }

    fn number(&self, item: &Item, node: &mut Node) {
        let Some(value) = &item.value else { return };
        if let Ok(number) = value.parse::<f64>() {
            node.set_numeric_value(number);
        } else {
            node.set_value(value.as_str());
        }
        if let Some(least) = item.value_min {
            node.set_min_numeric_value(least);
        }
        if let Some(most) = item.value_max {
            node.set_max_numeric_value(most);
        }
    }

    /// A field's text, and in the one with the keyboard the caret.
    fn lines(&mut self, field: NodeId, item: &Item, node: &mut Node) -> Vec<NodeId> {
        let live = self.text.filter(|_| item.focused && item.editor);
        let (text, lines) = live.map_or((item.value.as_deref().unwrap_or(""), None), |live| {
            (live.text.as_str(), live.lines.as_deref())
        });
        let runs = runs(text, lines);
        let ids: Vec<NodeId> = (0..runs.len() as u64)
            .map(|line| NodeId(LINES | (field.0 << LINES_BITS) | line))
            .collect();
        for (index, run) in runs.iter().enumerate() {
            let mut line = Node::new(Role::TextRun);
            line.set_value(run.text.as_str());
            line.set_character_lengths(run.lengths.as_slice());
            line.set_word_starts(run.words.as_slice());
            if run.continues && index + 1 < ids.len() {
                line.set_next_on_line(ids[index + 1]);
            }
            if index > 0 && runs[index - 1].continues {
                line.set_previous_on_line(ids[index - 1]);
            }
            self.nodes.push((ids[index], line));
        }
        if let Some(live) = live {
            node.set_text_selection(TextSelection {
                anchor: position(&runs, &ids, live.anchor),
                focus: position(&runs, &ids, live.focus),
            });
            node.add_action(Action::SetTextSelection);
            if !item.read_only {
                node.add_action(Action::ReplaceSelectedText);
            }
            self.places.field = Some(field);
            self.places.lease = [live.token, live.revision];
            self.places.runs = ids
                .iter()
                .copied()
                .zip(runs.into_iter().map(|run| run.starts))
                .collect();
        }
        ids
    }
}

fn update(roots: &[Root], text: Option<&Text>, desktop: bool) -> (TreeUpdate, Places) {
    let mut building = Building {
        nodes: Vec::new(),
        seen: HashSet::new(),
        places: Places::default(),
        text,
        reading: None,
    };
    let mut window = Node::new(Role::Window);
    let mut children = Vec::new();
    let mut is_named = desktop;
    if desktop {
        window.set_label("Yore");
    }
    for root in roots {
        for item in &root.nodes {
            // An app's window is the window; what floats over it is in it.
            if !is_named && item.role == "window" {
                is_named = true;
                window.set_label(item.name.as_str());
                children.extend(building.children(root.root, &item.children));
            } else {
                children.extend(building.add(root.root, item));
            }
        }
    }
    window.set_children(children);
    building.nodes.push((WINDOW, window));
    let mut tree = TreeInfo::new(WINDOW);
    tree.toolkit_name = Some("Yore".into());
    let update = TreeUpdate {
        nodes: building.nodes,
        tree: Some(tree),
        tree_id: TreeId::ROOT,
        focus: building.reading.unwrap_or(WINDOW),
    };
    (update, building.places)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn built(tree: &str, text: Option<&str>, desktop: bool) -> (HashMap<u64, Node>, u64, Places) {
        let roots: Vec<Root> = serde_json::from_str(tree).unwrap();
        let text: Option<Text> = text.map(|text| serde_json::from_str(text).unwrap());
        let (update, places) = update(&roots, text.as_ref(), desktop);
        let nodes = update.nodes.into_iter().map(|(id, node)| (id.0, node));
        (nodes.collect(), update.focus.0, places)
    }

    fn request(action: Action, node: NodeId, data: Option<ActionData>) -> ActionRequest {
        ActionRequest {
            action,
            target_tree: TreeId::ROOT,
            target_node: node,
            data,
        }
    }

    #[test]
    fn what_is_asked_faster_than_it_is_heard_is_dropped() {
        let shared = Arc::new(Shared {
            signal: Signal::new().unwrap(),
            reader: AtomicI32::new(1),
            begun: AtomicI32::new(1),
            requests: Mutex::new(Vec::new()),
        });
        let mut asks = Asks(Arc::clone(&shared));
        for node in 0..10_000 {
            asks.do_action(request(Action::Click, NodeId(node), None));
        }
        let waiting = std::mem::take(&mut *shared.requests.lock().unwrap());
        assert_eq!(waiting.len(), MOST_WAITING);
        assert_eq!(waiting[0].target_node, NodeId(0));
        asks.do_action(request(Action::Click, NodeId(7), None));
        assert_eq!(shared.requests.lock().unwrap().len(), 1);
    }

    #[test]
    fn an_apps_window_is_the_window_and_its_menu_is_in_it() {
        let (nodes, focus, places) = built(
            r#"[
              {"root": 9, "nodes": [{"id": 9, "role": "menu", "name": "", "children": [
                {"id": 10, "role": "menuitem", "name": "Open", "reading": true, "children": []}]}]},
              {"root": 1, "nodes": [{"id": 1, "role": "window", "name": "Notes", "children": [
                {"id": 2, "role": "button", "name": "Close", "children": []}]}]}
            ]"#,
            None,
            false,
        );
        assert_eq!(nodes[&0].label(), Some("Notes"));
        assert_eq!(nodes[&0].children(), &[NodeId(9), NodeId(2)]);
        assert_eq!(focus, 10);
        let pressed = places.request(&request(Action::Click, NodeId(10), None));
        assert_eq!(pressed.unwrap().values, [20.0, 9.0, 10.0, 0.0, 0.0]);
    }

    #[test]
    fn the_desktop_holds_windows() {
        let (nodes, focus, _) = built(
            r#"[{"root": 1, "nodes": [{"id": 1, "role": "window", "name": "Notes"}]}]"#,
            None,
            true,
        );
        assert_eq!(nodes[&0].label(), Some("Yore"));
        assert_eq!(nodes[&1].label(), Some("Notes"));
        assert_eq!(focus, 0);
    }

    #[test]
    fn an_empty_tree_leaves_the_window_and_nothing_in_it() {
        let (nodes, focus, places) = built("[]", None, true);
        assert_eq!(nodes.len(), 1);
        assert!(nodes[&0].children().is_empty());
        assert_eq!(focus, 0);
        assert!(places.widgets.is_empty());
    }

    #[test]
    fn a_password_field_says_only_that_it_is_one() {
        let (nodes, focus, _) = built(
            r#"[{"root": 1, "nodes": [{"id": 3, "role": "textbox", "name": "Password",
              "protected": true, "value": "••••", "focused": true, "editor": true,
              "reading": true}]}]"#,
            None,
            false,
        );
        assert_eq!(focus, 3);
        assert_eq!(nodes[&3].role(), Role::PasswordInput);
        assert_eq!(nodes[&3].value(), None);
        assert!(nodes[&3].children().is_empty());
        assert_eq!(nodes.len(), 2);
    }

    #[test]
    fn the_caret_is_a_place_in_a_line_and_back() {
        // Drawn on three lines, the first two of them one written line; the
        // picture is two of UTF-16's units.
        let (nodes, _, places) = built(
            r#"[{"root": 1, "nodes": [{"id": 3, "role": "textarea", "name": "",
              "focused": true, "editor": true, "reading": true}]}]"#,
            Some(
                r#"{"lines": [[0, 4], [4, 7], [8, 8]], "selections": [], "multiline": true,
                  "token": 5, "revision": 7, "label": "", "text": "one 😀x\n", "anchor": 6,
                  "focus": 8, "left": 0, "top": 0, "width": 1, "height": 1, "readOnly": false,
                  "protected": false, "composing": false}"#,
            ),
            false,
        );
        let lines = nodes[&3].children();
        let written: Vec<_> = lines.iter().map(|id| nodes[&id.0].value()).collect();
        assert_eq!(written, [Some("one "), Some("😀x\n"), Some("")]);
        assert_eq!(nodes[&lines[1].0].character_lengths(), &[4, 1, 1]);
        let selection = *nodes[&3].text_selection().unwrap();
        assert_eq!(selection.anchor.node, lines[1]);
        assert_eq!(selection.anchor.character_index, 1);
        assert_eq!(selection.focus.node, lines[2]);
        let asked = places.request(&request(
            Action::SetTextSelection,
            NodeId(3),
            Some(ActionData::SetTextSelection(selection)),
        ));
        assert_eq!(asked.unwrap().values, [17.0, 5.0, 7.0, 6.0, 8.0]);
    }

    #[test]
    fn a_long_line_goes_on_in_the_next_run() {
        let runs = runs(&"ab ".repeat(100), None);
        assert_eq!(runs.len(), 2);
        assert!(runs[0].continues && !runs[1].continues);
        assert_eq!(runs[1].starts[0], 255);
        assert_eq!(runs[0].words[..3], [0, 3, 6]);
    }
}

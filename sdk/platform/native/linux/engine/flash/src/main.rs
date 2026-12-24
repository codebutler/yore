//! A Flash movie, on Ruffle, in this process.
//!
//!   flash <the screen's pixels to one of the desktop's>
//!
//! What movies kept comes first (`HEAR_KEPT`), then the movie (`HEAR_MOVIE`),
//! and that again to play it from its beginning. A movie is a stranger's
//! program: it reaches no network, opens no link and no file, and the process
//! itself has none of the user's.

mod engine;
mod keys;

use engine::Heard;
use ruffle_core::backend::audio::{
    AudioBackend, AudioMixer, AudioMixerProxy, DecodeError, RegisterError, SoundHandle,
    SoundInstanceHandle, SoundStreamInfo, SoundTransform, swf,
};
use ruffle_core::backend::navigator::{
    ErrorResponse, NavigationMethod, NavigatorBackend, NullExecutor, NullSpawner, OwnedFuture,
    Request, SuccessResponse, async_return, create_fetch_error,
};
use ruffle_core::backend::storage::StorageBackend;
use ruffle_core::config::{Letterbox, NetworkingAccessMode};
use ruffle_core::events::{MouseButton, MouseWheelDelta};
use ruffle_core::indexmap::IndexMap;
use ruffle_core::limits::ExecutionLimit;
use ruffle_core::loader::Error;
use ruffle_core::socket::{ConnectionState, SocketAction, SocketHandle};
use ruffle_core::tag_utils::SwfMovieData;
use ruffle_core::{
    Color, FloatDuration, Player, PlayerBuilder, PlayerEvent, ViewportDimensions,
    impl_audio_mixer_backend,
};
use ruffle_render_wgpu::backend::{
    WgpuRenderBackend, create_wgpu_instance, request_adapter_and_device,
};
use ruffle_render_wgpu::descriptors::Descriptors;
use ruffle_render_wgpu::target::TextureTarget;
use ruffle_render_wgpu::utils::capture_image;
use ruffle_video_software::backend::SoftwareVideoBackend;
use std::any::Any;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use url::{ParseError, Url};

const HEAR_KEPT: u32 = 0;
const HEAR_MOVIE: u32 = 1;
const HEAR_PLAYING: u32 = 2;
const SAY_KEEP: u32 = 0;
const SAY_FORGET: u32 = 1;

const RATE: u32 = 44100;
/// Sound is made this often at least, seconds.
const TURN: f64 = 0.01;
/// The most pixels of a picture there is room for (linux-session.ts).
const PIXELS: f64 = 2400.0 * 1800.0;
/// A movie has no more memory than this, bytes.
const MEMORY: u64 = 4 << 30;

type Renderer = WgpuRenderBackend<TextureTarget>;

// ── What a movie may have of the computer ────────────────────────────────

/// What movies keep (SharedObjects), which the app writes down.
#[derive(Clone, Default)]
struct Kept(Rc<RefCell<HashMap<String, Vec<u8>>>>);

/// A name's length, four bytes, and the name.
fn named(name: &str) -> Vec<u8> {
    let mut bytes = (name.len() as u32).to_le_bytes().to_vec();
    bytes.extend_from_slice(name.as_bytes());
    bytes
}

/// The other way: a name, and what comes after it.
fn split_name(bytes: &[u8]) -> Option<(String, &[u8])> {
    let (length, rest) = bytes.split_first_chunk::<4>()?;
    let (name, rest) = rest.split_at_checked(u32::from_le_bytes(*length) as usize)?;
    Some((String::from_utf8_lossy(name).into_owned(), rest))
}

impl StorageBackend for Kept {
    fn get(&self, name: &str) -> Option<Vec<u8>> {
        self.0.borrow().get(name).cloned()
    }
    fn put(&mut self, name: &str, value: &[u8]) -> bool {
        engine::say(SAY_KEEP, &named(name), value);
        self.0.borrow_mut().insert(name.into(), value.into());
        true
    }
    fn remove_key(&mut self, name: &str) {
        if self.0.borrow_mut().remove(name).is_some() {
            engine::say(SAY_FORGET, &named(name), &[]);
        }
    }
}

/// Goes nowhere and fetches nothing.
struct Nowhere(NullSpawner);

impl NavigatorBackend for Nowhere {
    fn navigate_to_url(
        &self,
        _url: &str,
        _target: &str,
        _vars: Option<(NavigationMethod, IndexMap<String, String>)>,
    ) {
    }
    fn fetch(&self, request: Request) -> OwnedFuture<Box<dyn SuccessResponse>, ErrorResponse> {
        async_return(Err(create_fetch_error(
            request.url(),
            Error::BlockedHost("a movie has no network and no files".into()),
        )))
    }
    fn resolve_url(&self, url: &str) -> Result<Url, ParseError> {
        Url::parse(url)
    }
    fn spawn_future(&mut self, future: OwnedFuture<(), Error>) {
        self.0.spawn_local(future);
    }
    fn pre_process_url(&self, url: Url) -> Url {
        url
    }
    fn connect_socket(
        &mut self,
        _host: String,
        _port: u16,
        _timeout: Duration,
        handle: SocketHandle,
        _receiver: async_channel::Receiver<Vec<u8>>,
        sender: async_channel::Sender<SocketAction>,
    ) {
        let _ = sender.try_send(SocketAction::Connect(handle, ConnectionState::Failed));
    }
}

/// Its sound is mixed as time goes by, below.
struct Sound {
    mixer: AudioMixer,
}

impl AudioBackend for Sound {
    fn play(&mut self) {}
    fn pause(&mut self) {}
    impl_audio_mixer_backend!(mixer);
}

// ── The movie ────────────────────────────────────────────────────────────

/// Its size in the screen's pixels, no larger than there is room for, and how
/// many of them are one of the desktop's.
#[derive(Clone, Copy)]
struct Size {
    width: u32,
    height: u32,
    scale: f64,
}

impl Size {
    fn new(width: u32, height: u32, scale: f64) -> Self {
        let (width, height) = (f64::from(width.max(1)), f64::from(height.max(1)));
        let smaller = (PIXELS / (width * height)).sqrt().min(1.0);
        Self {
            width: ((width * smaller) as u32).max(1),
            height: ((height * smaller) as u32).max(1),
            scale: scale * smaller,
        }
    }
}

struct Movie {
    player: Arc<Mutex<Player>>,
    futures: NullExecutor,
    mixer: AudioMixerProxy,
    loaded: bool,
}

impl Movie {
    fn new(drawn_by: &Arc<Descriptors>, movie: SwfMovieData, kept: &Kept, size: Size) -> Self {
        let futures = NullExecutor::new();
        let mixer = AudioMixer::new(2, RATE);
        let heard = mixer.proxy();
        let renderer = TextureTarget::new(&drawn_by.device, (size.width, size.height))
            .and_then(|target| Renderer::new(drawn_by.clone(), target))
            .unwrap_or_else(|error| engine::fail(&error.to_string()));
        let player = PlayerBuilder::new()
            .with_renderer(renderer)
            .with_audio(Sound { mixer })
            .with_navigator(Nowhere(futures.spawner()))
            .with_storage(Box::new(kept.clone()))
            .with_video(SoftwareVideoBackend::new())
            .with_allow_networking(NetworkingAccessMode::None)
            .with_letterbox(Letterbox::On)
            .with_viewport_dimensions(size.width, size.height, size.scale)
            .with_autoplay(true)
            .with_movie(movie)
            .build();
        player
            .lock()
            .expect("nobody else has it")
            .set_background_color(Some(Color::BLACK));
        Self {
            player,
            futures,
            mixer: heard,
            loaded: false,
        }
    }

    fn player(&self) -> MutexGuard<'_, Player> {
        self.player.lock().expect("nobody else has it")
    }

    fn resize(&self, size: Size) {
        self.player().set_viewport_dimensions(ViewportDimensions {
            width: size.width,
            height: size.height,
            scale_factor: size.scale,
        });
    }

    fn turn(&mut self, seconds: f64) {
        if !self.loaded {
            let mut limit = ExecutionLimit::with_max_ops_and_time(10_000, Duration::from_millis(8));
            let loaded = self.player().preload(&mut limit);
            self.loaded = loaded;
        }
        self.player().tick(FloatDuration::from_secs(seconds));
        self.futures.run();
    }

    /// Draws it, if anything changed and the app has taken the pictures before.
    fn draw(&self, size: Size) {
        let mut player = self.player();
        if !player.needs_render() {
            return;
        }
        let Some(picture) = engine::picture(size.width, size.height) else {
            return;
        };
        player.render();
        let renderer: &dyn Any = player.renderer();
        let renderer = renderer
            .downcast_ref::<Renderer>()
            .expect("it is the one it was given");
        let Some(drawn) = &renderer.target().buffer else {
            return;
        };
        let (buffer, dimensions) = drawn.buffer.inner();
        capture_image(renderer.device(), buffer, dimensions, None, |bytes, row| {
            let wide = size.width as usize * 4;
            for (to, from) in picture
                .chunks_exact_mut(wide)
                .zip(bytes.chunks(row as usize))
            {
                to.copy_from_slice(&from[..wide]);
            }
        });
        engine::show();
    }

    fn hear(&self, heard: &Heard, size: Size) {
        let mut player = self.player();
        match *heard {
            Heard::Key {
                down,
                usage,
                character,
                modifiers,
            } => {
                let key = keys::key(usage, character);
                if !down {
                    player.handle_event(PlayerEvent::KeyUp { key });
                    return;
                }
                player.handle_event(PlayerEvent::KeyDown { key });
                if let Some(code) = keys::text_control(usage, character, modifiers) {
                    player.handle_event(PlayerEvent::TextControl { code });
                } else if modifiers & engine::CONTROL == 0
                    && let Some(codepoint) = char::from_u32(character).filter(|c| !c.is_control())
                {
                    player.handle_event(PlayerEvent::TextInput { codepoint });
                }
            }
            Heard::Pointer { what, button, x, y } => {
                let (x, y) = (
                    f64::from(x) * f64::from(size.width),
                    f64::from(y) * f64::from(size.height),
                );
                let button = match button {
                    0 => MouseButton::Left,
                    1 => MouseButton::Middle,
                    2 => MouseButton::Right,
                    _ => MouseButton::Unknown,
                };
                player.set_mouse_in_stage(true);
                player.handle_event(match what {
                    engine::POINTER_MOVE => PlayerEvent::MouseMove { x, y },
                    engine::POINTER_DOWN => PlayerEvent::MouseDown {
                        x,
                        y,
                        button,
                        index: None,
                    },
                    _ => PlayerEvent::MouseUp { x, y, button },
                });
            }
            Heard::Wheel { dy } => {
                let delta = MouseWheelDelta::Pixels(-f64::from(dy));
                player.handle_event(PlayerEvent::MouseWheel { delta });
            }
            Heard::Size { .. } | Heard::Own { .. } => {}
        }
    }
}

fn read_movie(bytes: &[u8]) -> SwfMovieData {
    let Some((name, bytes)) = split_name(bytes) else {
        engine::fail("This is no movie");
    };
    // It is where it would be if it had a place: what it keeps goes by that.
    let mut url = Url::parse("file:///").expect("it is one");
    if let Ok(mut path) = url.path_segments_mut() {
        path.push(&name);
    }
    SwfMovieData::from_data(bytes, url.into(), None, None)
        .unwrap_or_else(|error| engine::fail(&error.to_string()))
}

// ── The process ──────────────────────────────────────────────────────────

fn limit_memory() {
    #[repr(C)]
    struct Limit {
        now: u64,
        most: u64,
    }
    unsafe extern "C" {
        fn setrlimit(what: std::ffi::c_int, limit: *const Limit) -> std::ffi::c_int;
    }
    const RLIMIT_DATA: std::ffi::c_int = 2;
    let limit = Limit {
        now: MEMORY,
        most: MEMORY,
    };
    // SAFETY: a call that reads the one limit it is given.
    unsafe { setrlimit(RLIMIT_DATA, &limit) };
}

fn graphics() -> Arc<Descriptors> {
    // SAFETY: there is no other thread yet. A driver would keep its shaders in
    // the user's files, which there are none of here.
    unsafe { std::env::set_var("MESA_SHADER_CACHE_DISABLE", "true") };
    let wanted = wgpu::Backends::VULKAN | wgpu::Backends::GL;
    let instance = create_wgpu_instance(wanted, wgpu::BackendOptions::default(), None);
    let mut futures = NullExecutor::new();
    let found = Rc::new(RefCell::new(None));
    let finding = found.clone();
    futures.spawner().spawn_local(Box::pin(async move {
        let got =
            request_adapter_and_device(wanted, &instance, None, wgpu::PowerPreference::LowPower)
                .await
                .map(|(adapter, device, queue)| Descriptors::new(instance, adapter, device, queue))
                .map_err(|error| error.to_string());
        finding.replace(Some(got));
        Ok(())
    }));
    futures.run();
    match found.take() {
        Some(Ok(descriptors)) => Arc::new(descriptors),
        Some(Err(why)) => engine::fail(&why),
        None => engine::fail("The graphics of this computer do not answer"),
    }
}

fn main() {
    std::panic::set_hook(Box::new(|panic| {
        eprintln!("{panic}");
        engine::fail(&format!("Ruffle failed: {panic}"));
    }));
    let scale = std::env::args()
        .nth(1)
        .and_then(|word| word.parse::<f64>().ok())
        .filter(|scale| scale.is_finite() && *scale > 0.0)
        .unwrap_or(1.0);
    let mut size = Size::new(550, 400, scale);
    let kept = Kept::default();
    let descriptors = graphics();
    // Drivers load the rest of themselves with the first picture. After that,
    // of all files, the system's own are enough.
    drop({
        let first = Movie::new(&descriptors, SwfMovieData::empty(9, None), &kept, size);
        first.player().render();
        first
    });
    limit_memory();
    engine::open(c"/usr");

    let mut movie: Option<Movie> = None;
    let mut playing = true;
    let mut before = engine::now();
    let mut owed = 0.0;
    let mut samples = Vec::new();
    // How long it has been silent, in frames: silence is not said for long.
    let mut silent = usize::MAX;
    loop {
        let running = playing && !engine::paused() && movie.is_some();
        let until = engine::now()
            + match &movie {
                Some(movie) if running => {
                    let next = movie.player().time_til_next_frame().as_secs_f64();
                    next.clamp(0.001, TURN)
                }
                Some(movie) if movie.player().needs_render() => TURN,
                _ => 60.0,
            };
        let Some(heard) = engine::wait(until) else {
            break;
        };
        for one in heard {
            match one {
                Heard::Size { width, height } => {
                    size = Size::new(width, height, scale);
                    if let Some(movie) = &movie {
                        movie.resize(size);
                    }
                }
                Heard::Own {
                    kind: HEAR_KEPT,
                    bytes,
                } => {
                    if let Some((name, value)) = split_name(&bytes) {
                        kept.0.borrow_mut().insert(name, value.into());
                    }
                }
                Heard::Own {
                    kind: HEAR_MOVIE,
                    bytes,
                } => {
                    let first = movie.is_none();
                    if let Some(old) = movie.take() {
                        old.player().flush_shared_objects();
                    }
                    movie = Some(Movie::new(&descriptors, read_movie(&bytes), &kept, size));
                    playing = true;
                    if first {
                        engine::ready();
                    }
                }
                Heard::Own {
                    kind: HEAR_PLAYING,
                    bytes,
                } => {
                    playing = bytes.first() == Some(&1);
                    if let Some(movie) = &movie {
                        movie.player().set_is_playing(playing);
                    }
                }
                Heard::Own { .. } => {}
                other => {
                    if let Some(movie) = &movie {
                        movie.hear(&other, size);
                    }
                }
            }
        }
        let now = engine::now();
        // It was held up: it goes on from here.
        let went = (now - before).min(0.25);
        before = now;
        let Some(movie) = &mut movie else {
            continue;
        };
        if playing && !engine::paused() {
            movie.turn(went);
            owed += went * f64::from(RATE);
            let frames = owed as usize;
            owed -= frames as f64;
            samples.resize(frames * 2, 0i16);
            movie.mixer.mix(&mut samples);
            silent = if samples.iter().any(|sample| *sample != 0) {
                0
            } else {
                silent.saturating_add(frames)
            };
            if silent < RATE as usize && frames > 0 {
                engine::play(RATE, &samples);
            }
        }
        movie.draw(size);
    }
    if let Some(movie) = &movie {
        movie.player().flush_shared_objects();
    }
}

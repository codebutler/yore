//! Native host WebRTC event-queue shim over libdatachannel's C API.
//!
//! Replaces `sdk/platform/native/rtc/yore-rtc.c`. libdatachannel invokes its
//! callbacks on background threads and only keeps string/buffer arguments alive
//! for the duration of each callback. This module copies callback payloads into
//! a mutex-guarded queue that JavaScript polls on its single thread via
//! `yrtc_next_size` and `yrtc_take`.

use std::collections::VecDeque;
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::Mutex;

const YRTC_LOCAL_DESCRIPTION: i32 = 1; // id = pc; a = type, b = sdp
const YRTC_LOCAL_CANDIDATE: i32 = 2; // id = pc; a = candidate, b = mid
const YRTC_STATE: i32 = 3; // id = pc; arg = rtcState
const YRTC_ICE_STATE: i32 = 4; // id = pc; arg = rtcIceState
const YRTC_GATHERING_STATE: i32 = 5; // id = pc; arg = rtcGatheringState
const YRTC_SIGNALING_STATE: i32 = 6; // id = pc; arg = rtcSignalingState
const YRTC_DATA_CHANNEL: i32 = 7; // id = pc; arg = dc; a = label
const YRTC_OPEN: i32 = 8; // id = dc
const YRTC_CLOSED: i32 = 9; // id = dc
const YRTC_ERROR: i32 = 10; // id = dc; a = message
const YRTC_MESSAGE: i32 = 11; // id = dc; arg = 1 binary, 0 text; a = bytes
const YRTC_BUFFERED_LOW: i32 = 12; // id = dc

const MAX_ICE_SERVERS: usize = 32;
const HEADER_BYTES: usize = 20;

#[repr(C)]
struct RtcConfiguration {
    ice_servers: *const *const c_char,
    ice_servers_count: c_int,
    proxy_server: *const c_char,
    bind_address: *const c_char,
    certificate_type: c_int,
    ice_transport_policy: c_int,
    enable_ice_tcp: bool,
    enable_ice_udp_mux: bool,
    disable_auto_negotiation: bool,
    force_media_transport: bool,
    port_range_begin: u16,
    port_range_end: u16,
    mtu: c_int,
    max_message_size: c_int,
}

type RtcLogCallback = Option<unsafe extern "C" fn(level: c_int, message: *const c_char)>;
type RtcDescriptionCallback =
    unsafe extern "C" fn(pc: c_int, sdp: *const c_char, kind: *const c_char, ptr: *mut c_void);
type RtcCandidateCallback =
    unsafe extern "C" fn(pc: c_int, cand: *const c_char, mid: *const c_char, ptr: *mut c_void);
type RtcStateCallback = unsafe extern "C" fn(pc: c_int, state: c_int, ptr: *mut c_void);
type RtcDataChannelCallback = unsafe extern "C" fn(pc: c_int, dc: c_int, ptr: *mut c_void);
type RtcSimpleCallback = unsafe extern "C" fn(id: c_int, ptr: *mut c_void);
type RtcErrorCallback = unsafe extern "C" fn(id: c_int, error: *const c_char, ptr: *mut c_void);
type RtcMessageCallback =
    unsafe extern "C" fn(id: c_int, message: *const c_char, size: c_int, ptr: *mut c_void);

#[cfg(not(test))]
unsafe extern "C" {
    fn rtcInitLogger(level: c_int, cb: RtcLogCallback);
    fn rtcCreatePeerConnection(config: *const RtcConfiguration) -> c_int;
    fn rtcSetLocalDescriptionCallback(pc: c_int, cb: RtcDescriptionCallback) -> c_int;
    fn rtcSetLocalCandidateCallback(pc: c_int, cb: RtcCandidateCallback) -> c_int;
    fn rtcSetStateChangeCallback(pc: c_int, cb: RtcStateCallback) -> c_int;
    fn rtcSetIceStateChangeCallback(pc: c_int, cb: RtcStateCallback) -> c_int;
    fn rtcSetGatheringStateChangeCallback(pc: c_int, cb: RtcStateCallback) -> c_int;
    fn rtcSetSignalingStateChangeCallback(pc: c_int, cb: RtcStateCallback) -> c_int;
    fn rtcSetDataChannelCallback(pc: c_int, cb: RtcDataChannelCallback) -> c_int;
    fn rtcCreateDataChannel(pc: c_int, label: *const c_char) -> c_int;
    fn rtcGetDataChannelLabel(dc: c_int, buffer: *mut c_char, size: c_int) -> c_int;
    fn rtcSetOpenCallback(id: c_int, cb: RtcSimpleCallback) -> c_int;
    fn rtcSetClosedCallback(id: c_int, cb: RtcSimpleCallback) -> c_int;
    fn rtcSetErrorCallback(id: c_int, cb: RtcErrorCallback) -> c_int;
    fn rtcSetMessageCallback(id: c_int, cb: RtcMessageCallback) -> c_int;
    fn rtcSetBufferedAmountLowCallback(id: c_int, cb: RtcSimpleCallback) -> c_int;
}

#[cfg(test)]
use mock_libdatachannel::{
    rtcCreateDataChannel, rtcCreatePeerConnection, rtcGetDataChannelLabel, rtcInitLogger,
    rtcSetBufferedAmountLowCallback, rtcSetClosedCallback, rtcSetDataChannelCallback,
    rtcSetErrorCallback, rtcSetGatheringStateChangeCallback, rtcSetIceStateChangeCallback,
    rtcSetLocalCandidateCallback, rtcSetLocalDescriptionCallback, rtcSetMessageCallback,
    rtcSetOpenCallback, rtcSetSignalingStateChangeCallback, rtcSetStateChangeCallback,
};

struct Event {
    kind: i32,
    id: i32,
    arg: i32,
    a: Vec<u8>,
    b: Vec<u8>,
}

impl Event {
    fn encoded_size(&self) -> i32 {
        let total = HEADER_BYTES
            .checked_add(self.a.len())
            .and_then(|n| n.checked_add(self.b.len()))
            .and_then(|n| i32::try_from(n).ok());
        match total {
            Some(size) => size,
            None => std::process::abort(),
        }
    }
}

static QUEUE: Mutex<VecDeque<Event>> = Mutex::new(VecDeque::new());

fn push(kind: i32, id: i32, arg: i32, a: &[u8], b: &[u8]) {
    let event = Event {
        kind,
        id,
        arg,
        a: a.to_vec(),
        b: b.to_vec(),
    };
    let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    queue.push_back(event);
}

unsafe fn c_bytes<'a>(text: *const c_char) -> &'a [u8] {
    if text.is_null() {
        &[]
    } else {
        unsafe { CStr::from_ptr(text) }.to_bytes()
    }
}

unsafe extern "C" fn on_description(
    pc: c_int,
    sdp: *const c_char,
    kind: *const c_char,
    _ptr: *mut c_void,
) {
    let _ = std::panic::catch_unwind(|| {
        let a = unsafe { c_bytes(kind) };
        let b = unsafe { c_bytes(sdp) };
        push(YRTC_LOCAL_DESCRIPTION, pc, 0, a, b);
    });
}

unsafe extern "C" fn on_candidate(
    pc: c_int,
    candidate: *const c_char,
    mid: *const c_char,
    _ptr: *mut c_void,
) {
    let _ = std::panic::catch_unwind(|| {
        let a = unsafe { c_bytes(candidate) };
        let b = unsafe { c_bytes(mid) };
        push(YRTC_LOCAL_CANDIDATE, pc, 0, a, b);
    });
}

unsafe extern "C" fn on_state(pc: c_int, state: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_STATE, pc, state, &[], &[]);
    });
}

unsafe extern "C" fn on_ice_state(pc: c_int, state: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_ICE_STATE, pc, state, &[], &[]);
    });
}

unsafe extern "C" fn on_gathering(pc: c_int, state: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_GATHERING_STATE, pc, state, &[], &[]);
    });
}

unsafe extern "C" fn on_signaling(pc: c_int, state: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_SIGNALING_STATE, pc, state, &[], &[]);
    });
}

unsafe extern "C" fn on_open(dc: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_OPEN, dc, 0, &[], &[]);
    });
}

unsafe extern "C" fn on_closed(dc: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_CLOSED, dc, 0, &[], &[]);
    });
}

unsafe extern "C" fn on_error(dc: c_int, message: *const c_char, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        let a = unsafe { c_bytes(message) };
        push(YRTC_ERROR, dc, 0, a, &[]);
    });
}

unsafe extern "C" fn on_message(dc: c_int, message: *const c_char, size: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        // A negative size is a text message, NUL-terminated.
        if size < 0 {
            let a = unsafe { c_bytes(message) };
            push(YRTC_MESSAGE, dc, 0, a, &[]);
        } else {
            let a = if message.is_null() || size == 0 {
                &[]
            } else {
                unsafe { std::slice::from_raw_parts(message.cast::<u8>(), size as usize) }
            };
            push(YRTC_MESSAGE, dc, 1, a, &[]);
        }
    });
}

unsafe extern "C" fn on_buffered_low(dc: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        push(YRTC_BUFFERED_LOW, dc, 0, &[], &[]);
    });
}

// Channel callbacks are set before the channel is reported, so nothing it
// says between its creation and JavaScript's first look is lost.
fn watch_channel(dc: c_int) {
    unsafe {
        rtcSetOpenCallback(dc, on_open);
        rtcSetClosedCallback(dc, on_closed);
        rtcSetErrorCallback(dc, on_error);
        rtcSetMessageCallback(dc, on_message);
        rtcSetBufferedAmountLowCallback(dc, on_buffered_low);
    }
}

unsafe extern "C" fn on_data_channel(pc: c_int, dc: c_int, _ptr: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        watch_channel(dc);
        let mut label = [0u8; 256];
        let length = unsafe {
            rtcGetDataChannelLabel(
                dc,
                label.as_mut_ptr().cast::<c_char>(),
                label.len() as c_int,
            )
        };
        let bytes = if length > 0 {
            let n = ((length - 1) as usize).min(label.len());
            &label[..n]
        } else {
            &[]
        };
        push(YRTC_DATA_CHANNEL, pc, dc, bytes, &[]);
    });
}

/// A peer connection that negotiates only when told to (as a browser's does
/// under perfect negotiation), with every event queued. `ice_servers` is
/// newline-separated libdatachannel server URLs. Returns the id, or < 0.
///
/// # Safety
/// If non-null, `ice_servers` must point to a NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yrtc_peer_connection(
    ice_servers: *const c_char,
    max_message_size: c_int,
) -> c_int {
    std::panic::catch_unwind(|| {
        let owned_servers: Vec<CString> = if ice_servers.is_null() {
            Vec::new()
        } else {
            unsafe { CStr::from_ptr(ice_servers) }
                .to_bytes()
                .split(|&b| b == b'\n')
                .filter(|line| !line.is_empty())
                .take(MAX_ICE_SERVERS)
                .filter_map(|line| CString::new(line).ok())
                .collect()
        };
        let server_ptrs: Vec<*const c_char> = owned_servers.iter().map(|s| s.as_ptr()).collect();
        let config = RtcConfiguration {
            ice_servers: if server_ptrs.is_empty() {
                std::ptr::null()
            } else {
                server_ptrs.as_ptr()
            },
            ice_servers_count: server_ptrs.len() as c_int,
            proxy_server: std::ptr::null(),
            bind_address: std::ptr::null(),
            certificate_type: 0,
            ice_transport_policy: 0,
            enable_ice_tcp: false,
            enable_ice_udp_mux: false,
            disable_auto_negotiation: true,
            force_media_transport: false,
            port_range_begin: 0,
            port_range_end: 0,
            mtu: 0,
            max_message_size,
        };
        let pc = unsafe { rtcCreatePeerConnection(&config) };
        if pc < 0 {
            return pc;
        }
        unsafe {
            rtcSetLocalDescriptionCallback(pc, on_description);
            rtcSetLocalCandidateCallback(pc, on_candidate);
            rtcSetStateChangeCallback(pc, on_state);
            rtcSetIceStateChangeCallback(pc, on_ice_state);
            rtcSetGatheringStateChangeCallback(pc, on_gathering);
            rtcSetSignalingStateChangeCallback(pc, on_signaling);
            rtcSetDataChannelCallback(pc, on_data_channel);
        }
        pc
    })
    .unwrap_or(-2)
}

/// A reliable, ordered data channel with every event queued.
///
/// # Safety
/// `label` must point to a NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yrtc_data_channel(pc: c_int, label: *const c_char) -> c_int {
    std::panic::catch_unwind(|| {
        let dc = unsafe { rtcCreateDataChannel(pc, label) };
        if dc >= 0 {
            watch_channel(dc);
        }
        dc
    })
    .unwrap_or(-2)
}

/// The size `yrtc_take` needs for the next event, or 0 when there is none.
#[unsafe(no_mangle)]
pub extern "C" fn yrtc_next_size() -> i32 {
    std::panic::catch_unwind(|| {
        let queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        queue.front().map_or(0, Event::encoded_size)
    })
    .unwrap_or(0)
}

/// Writes the next event into `out` and removes it: kind, id, arg, the two
/// lengths (little-endian 32-bit), then the bytes. Returns its size, 0 when
/// the queue is empty, or the negated size needed when `capacity` is short.
///
/// # Safety
/// If non-null and `capacity > 0`, `out` must be valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yrtc_take(out: *mut u8, capacity: i32) -> i32 {
    std::panic::catch_unwind(|| {
        let event = {
            let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
            let Some(front) = queue.front() else {
                return 0;
            };
            let size = front.encoded_size();
            if size > capacity || out.is_null() {
                return -size;
            }
            queue.pop_front().expect("front was present")
        };
        let size = event.encoded_size();
        let header: [i32; 5] = [
            event.kind,
            event.id,
            event.arg,
            event.a.len() as i32,
            event.b.len() as i32,
        ];
        let dest = unsafe { std::slice::from_raw_parts_mut(out, size as usize) };
        for (i, word) in header.iter().enumerate() {
            dest[i * 4..(i + 1) * 4].copy_from_slice(&word.to_le_bytes());
        }
        let a_end = HEADER_BYTES + event.a.len();
        dest[HEADER_BYTES..a_end].copy_from_slice(&event.a);
        dest[a_end..a_end + event.b.len()].copy_from_slice(&event.b);
        size
    })
    .unwrap_or(0)
}

/// libdatachannel's log, at `level` (rtcLogLevel), to stderr.
#[unsafe(no_mangle)]
pub extern "C" fn yrtc_log(level: c_int) {
    let _ = std::panic::catch_unwind(|| unsafe {
        rtcInitLogger(level, None);
    });
}

#[cfg(test)]
#[allow(non_snake_case)]
mod mock_libdatachannel {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct MockState {
        pub last_servers: Vec<String>,
        pub last_disable_auto_negotiation: bool,
        pub last_max_message_size: i32,
        pub last_log_level: Option<i32>,
        pub next_pc: i32,
        pub next_dc: i32,
        pub callbacks_registered: usize,
        pub channel_callbacks_registered: usize,
        pub dc_label: String,
    }

    pub static MOCK: Mutex<MockState> = Mutex::new(MockState {
        last_servers: Vec::new(),
        last_disable_auto_negotiation: false,
        last_max_message_size: 0,
        last_log_level: None,
        next_pc: 10,
        next_dc: 20,
        callbacks_registered: 0,
        channel_callbacks_registered: 0,
        dc_label: String::new(),
    });

    pub unsafe fn rtcInitLogger(level: c_int, _cb: RtcLogCallback) {
        MOCK.lock().unwrap().last_log_level = Some(level);
    }

    pub unsafe fn rtcCreatePeerConnection(config: *const RtcConfiguration) -> c_int {
        let cfg = unsafe { &*config };
        let mut servers = Vec::new();
        if !cfg.ice_servers.is_null() && cfg.ice_servers_count > 0 {
            let slice = unsafe {
                std::slice::from_raw_parts(cfg.ice_servers, cfg.ice_servers_count as usize)
            };
            for &ptr in slice {
                let s = unsafe { CStr::from_ptr(ptr) }
                    .to_string_lossy()
                    .into_owned();
                servers.push(s);
            }
        }
        let mut m = MOCK.lock().unwrap();
        m.last_servers = servers;
        m.last_disable_auto_negotiation = cfg.disable_auto_negotiation;
        m.last_max_message_size = cfg.max_message_size;
        m.callbacks_registered = 0;
        let pc = m.next_pc;
        m.next_pc += 1;
        pc
    }

    pub unsafe fn rtcSetLocalDescriptionCallback(_pc: c_int, _cb: RtcDescriptionCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetLocalCandidateCallback(_pc: c_int, _cb: RtcCandidateCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetStateChangeCallback(_pc: c_int, _cb: RtcStateCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetIceStateChangeCallback(_pc: c_int, _cb: RtcStateCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetGatheringStateChangeCallback(_pc: c_int, _cb: RtcStateCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetSignalingStateChangeCallback(_pc: c_int, _cb: RtcStateCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetDataChannelCallback(_pc: c_int, _cb: RtcDataChannelCallback) -> c_int {
        MOCK.lock().unwrap().callbacks_registered += 1;
        0
    }

    pub unsafe fn rtcCreateDataChannel(_pc: c_int, _label: *const c_char) -> c_int {
        let mut m = MOCK.lock().unwrap();
        m.channel_callbacks_registered = 0;
        let dc = m.next_dc;
        m.next_dc += 1;
        dc
    }

    pub unsafe fn rtcGetDataChannelLabel(_dc: c_int, buffer: *mut c_char, size: c_int) -> c_int {
        let label = MOCK.lock().unwrap().dc_label.clone();
        let bytes = label.as_bytes();
        let max_copy = (size as usize).saturating_sub(1).min(bytes.len());
        let out = unsafe { std::slice::from_raw_parts_mut(buffer.cast::<u8>(), size as usize) };
        out[..max_copy].copy_from_slice(&bytes[..max_copy]);
        out[max_copy] = 0;
        (max_copy + 1) as c_int
    }

    pub unsafe fn rtcSetOpenCallback(_id: c_int, _cb: RtcSimpleCallback) -> c_int {
        MOCK.lock().unwrap().channel_callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetClosedCallback(_id: c_int, _cb: RtcSimpleCallback) -> c_int {
        MOCK.lock().unwrap().channel_callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetErrorCallback(_id: c_int, _cb: RtcErrorCallback) -> c_int {
        MOCK.lock().unwrap().channel_callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetMessageCallback(_id: c_int, _cb: RtcMessageCallback) -> c_int {
        MOCK.lock().unwrap().channel_callbacks_registered += 1;
        0
    }
    pub unsafe fn rtcSetBufferedAmountLowCallback(_id: c_int, _cb: RtcSimpleCallback) -> c_int {
        MOCK.lock().unwrap().channel_callbacks_registered += 1;
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn drain_queue() {
        QUEUE.lock().unwrap().clear();
    }

    fn read_header(buf: &[u8]) -> [i32; 5] {
        let mut h = [0i32; 5];
        for (i, slot) in h.iter_mut().enumerate() {
            *slot = i32::from_le_bytes(buf[i * 4..(i + 1) * 4].try_into().unwrap());
        }
        h
    }

    #[test]
    fn peer_connection_parses_ice_servers_and_registers_callbacks() {
        let _guard = TEST_LOCK.lock().unwrap();
        drain_queue();
        let servers = CString::new("\nstun:a.example:3478\n\nturn:u:p@b.example:443\n").unwrap();
        let pc = unsafe { yrtc_peer_connection(servers.as_ptr(), 65536) };
        assert!(pc >= 10);
        let mock = mock_libdatachannel::MOCK.lock().unwrap();
        assert_eq!(
            mock.last_servers,
            vec!["stun:a.example:3478", "turn:u:p@b.example:443"]
        );
        assert!(mock.last_disable_auto_negotiation);
        assert_eq!(mock.last_max_message_size, 65536);
        assert_eq!(mock.callbacks_registered, 7);
    }

    #[test]
    fn queue_preserves_order_and_handles_short_capacity() {
        let _guard = TEST_LOCK.lock().unwrap();
        drain_queue();
        assert_eq!(yrtc_next_size(), 0);
        let mut buf = [0u8; 64];
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), buf.len() as i32) }, 0);

        let kind = CString::new("offer").unwrap();
        let sdp = CString::new("v=0\r\n").unwrap();
        unsafe { on_description(7, sdp.as_ptr(), kind.as_ptr(), std::ptr::null_mut()) };
        unsafe { on_message(9, c"hello".as_ptr(), -1, std::ptr::null_mut()) };
        let bin = [1u8, 0, 2, 255];
        unsafe {
            on_message(
                9,
                bin.as_ptr().cast::<c_char>(),
                bin.len() as c_int,
                std::ptr::null_mut(),
            );
        }

        // First event: offer + v=0\r\n -> 20 + 5 + 5 = 30 bytes
        assert_eq!(yrtc_next_size(), 30);
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), 29) }, -30);
        assert_eq!(unsafe { yrtc_take(std::ptr::null_mut(), 64) }, -30);
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), 30) }, 30);
        assert_eq!(read_header(&buf), [YRTC_LOCAL_DESCRIPTION, 7, 0, 5, 5]);
        assert_eq!(&buf[20..25], b"offer");
        assert_eq!(&buf[25..30], b"v=0\r\n");

        // Second event: text message -> arg = 0
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), 64) }, 25);
        assert_eq!(read_header(&buf), [YRTC_MESSAGE, 9, 0, 5, 0]);
        assert_eq!(&buf[20..25], b"hello");

        // Third event: binary message -> arg = 1
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), 64) }, 24);
        assert_eq!(read_header(&buf), [YRTC_MESSAGE, 9, 1, 4, 0]);
        assert_eq!(&buf[20..24], &bin);

        assert_eq!(yrtc_next_size(), 0);
    }

    #[test]
    fn incoming_data_channel_watches_channel_and_strips_nul() {
        let _guard = TEST_LOCK.lock().unwrap();
        drain_queue();
        {
            let mut m = mock_libdatachannel::MOCK.lock().unwrap();
            m.dc_label = "chat".to_string();
            m.channel_callbacks_registered = 0;
        }
        unsafe { on_data_channel(3, 42, std::ptr::null_mut()) };
        assert_eq!(
            mock_libdatachannel::MOCK
                .lock()
                .unwrap()
                .channel_callbacks_registered,
            5
        );
        let mut buf = [0u8; 64];
        assert_eq!(unsafe { yrtc_take(buf.as_mut_ptr(), 64) }, 24);
        assert_eq!(read_header(&buf), [YRTC_DATA_CHANNEL, 3, 42, 4, 0]);
        assert_eq!(&buf[20..24], b"chat");
    }

    #[test]
    fn data_channel_and_log_delegate() {
        let _guard = TEST_LOCK.lock().unwrap();
        drain_queue();
        let dc = unsafe { yrtc_data_channel(1, c"data".as_ptr()) };
        assert!(dc >= 20);
        assert_eq!(
            mock_libdatachannel::MOCK
                .lock()
                .unwrap()
                .channel_callbacks_registered,
            5
        );
        yrtc_log(4);
        assert_eq!(
            mock_libdatachannel::MOCK.lock().unwrap().last_log_level,
            Some(4)
        );
    }
}

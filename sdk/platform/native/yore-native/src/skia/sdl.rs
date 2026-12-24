//! Exact C ABI bindings for the pinned SDL3 3.4.16 library.
//!
//! All struct layouts and constant values are verified against the pinned
//! SDL3 3.4.16 headers on macOS arm64 (see unit tests below).

#![allow(non_camel_case_types, dead_code)]

use std::ffi::{CStr, c_char, c_float, c_int, c_void};

pub type SDL_Window = c_void;
pub type SDL_MetalView = *mut c_void;
pub type SDL_Gamepad = c_void;
pub type SDL_Cursor = c_void;
pub type SDL_Camera = c_void;
pub type SDL_WindowID = u32;
pub type SDL_DisplayID = u32;
pub type SDL_JoystickID = u32;

/// A joystick's GUID; byte 14 names the SDL driver that reads it.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct SDL_GUID {
    pub data: [u8; 16],
}
pub type SDL_CameraID = u32;
pub type SDL_PropertiesID = u32;
pub type SDL_WindowFlags = u64;
pub type SDL_Keymod = u16;
pub type SDL_Keycode = u32;
pub type SDL_Scancode = u32;
pub type SDL_PixelFormat = u32;
pub type SDL_HitTestResult = c_int;
pub type SDL_SystemCursor = c_int;
pub type SDL_HintPriority = c_int;

pub const SDL_INIT_VIDEO: u32 = 0x0000_0020;
pub const SDL_INIT_GAMEPAD: u32 = 0x0000_2000;
pub const SDL_INIT_CAMERA: u32 = 0x0001_0000;

pub const SDL_HINT_DEFAULT: SDL_HintPriority = 0;
pub const SDL_HINT_OVERRIDE: SDL_HintPriority = 2;
pub const SDL_HINT_KEYCODE_OPTIONS: &CStr = c"SDL_KEYCODE_OPTIONS";
pub const SDL_HINT_MAC_SCROLL_MOMENTUM: &CStr = c"SDL_MAC_SCROLL_MOMENTUM";
pub const SDL_HINT_TOUCH_MOUSE_EVENTS: &CStr = c"SDL_TOUCH_MOUSE_EVENTS";
pub const SDL_PROP_WINDOW_COCOA_WINDOW_POINTER: &CStr = c"SDL.window.cocoa.window";
pub const SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER: &CStr = c"SDL.window.uikit.window";
pub const SDL_PROP_TEXTINPUT_TYPE_NUMBER: &CStr = c"SDL.textinput.type";
pub const SDL_PROP_TEXTINPUT_CAPITALIZATION_NUMBER: &CStr = c"SDL.textinput.capitalization";
pub const SDL_PROP_TEXTINPUT_AUTOCORRECT_BOOLEAN: &CStr = c"SDL.textinput.autocorrect";
/// `SDL_TextInputType` values (SDL_keyboard.h).
pub const SDL_TEXTINPUT_TYPE_TEXT: i64 = 0;
pub const SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_HIDDEN: i64 = 4;
/// `SDL_Capitalization` values (SDL_keyboard.h).
pub const SDL_CAPITALIZE_NONE: i64 = 0;
pub const SDL_CAPITALIZE_SENTENCES: i64 = 1;
pub const SDL_CAPITALIZE_WORDS: i64 = 2;
pub const SDL_CAPITALIZE_LETTERS: i64 = 3;

pub const SDL_WINDOW_HIDDEN: SDL_WindowFlags = 0x0000_0008;
pub const SDL_WINDOW_BORDERLESS: SDL_WindowFlags = 0x0000_0010;
pub const SDL_WINDOW_RESIZABLE: SDL_WindowFlags = 0x0000_0020;
pub const SDL_WINDOW_MINIMIZED: SDL_WindowFlags = 0x0000_0040;
pub const SDL_WINDOW_INPUT_FOCUS: SDL_WindowFlags = 0x0000_0200;
pub const SDL_WINDOW_HIGH_PIXEL_DENSITY: SDL_WindowFlags = 0x0000_2000;
pub const SDL_WINDOW_UTILITY: SDL_WindowFlags = 0x0002_0000;
/// The keyboard never goes to it.
pub const SDL_WINDOW_NOT_FOCUSABLE: SDL_WindowFlags = 0x8000_0000;
/// Its alpha is kept: what is behind the window shows through.
#[cfg(target_os = "linux")]
pub const SDL_WINDOW_TRANSPARENT: SDL_WindowFlags = 0x4000_0000;
pub const SDL_WINDOW_TOOLTIP: SDL_WindowFlags = 0x0004_0000;
pub const SDL_WINDOW_POPUP_MENU: SDL_WindowFlags = 0x0008_0000;
pub const SDL_WINDOW_METAL: SDL_WindowFlags = 0x2000_0000;

pub const SDL_PIXELFORMAT_RGBA32: SDL_PixelFormat = 0x1676_2004;
pub const SDL_PIXELFORMAT_ABGR8888: SDL_PixelFormat = 0x1676_2004;

pub const SDL_SYSTEM_CURSOR_COUNT: c_int = 20;

pub const SDL_HITTEST_NORMAL: SDL_HitTestResult = 0;
pub const SDL_HITTEST_RESIZE_LEFT: SDL_HitTestResult = 9;

pub const SDL_KMOD_NONE: SDL_Keymod = 0x0000;
pub const SDL_KMOD_LSHIFT: SDL_Keymod = 0x0001;
pub const SDL_KMOD_SHIFT: SDL_Keymod = 0x0003;
pub const SDL_KMOD_LCTRL: SDL_Keymod = 0x0040;
pub const SDL_KMOD_CTRL: SDL_Keymod = 0x00c0;
pub const SDL_KMOD_LALT: SDL_Keymod = 0x0100;
pub const SDL_KMOD_ALT: SDL_Keymod = 0x0300;
pub const SDL_KMOD_LGUI: SDL_Keymod = 0x0400;
pub const SDL_KMOD_GUI: SDL_Keymod = 0x0c00;
pub const SDL_KMOD_CAPS: SDL_Keymod = 0x2000;
pub const SDL_KMOD_MODE: SDL_Keymod = 0x4000;

pub const SDL_EVENT_QUIT: u32 = 0x100;
pub const SDL_EVENT_WINDOW_FIRST: u32 = 0x202;
pub const SDL_EVENT_FIRST: u32 = 0;
pub const SDL_EVENT_LAST: u32 = 0xFFFF;
/// `SDL_EventAction`: take events from the front of the queue.
pub const SDL_GETEVENT: c_int = 2;
pub const SDL_EVENT_WINDOW_SHOWN: u32 = 0x202;
pub const SDL_EVENT_WINDOW_HIDDEN: u32 = 0x203;
#[cfg(target_os = "linux")]
pub const SDL_EVENT_WINDOW_EXPOSED: u32 = 0x204;
pub const SDL_EVENT_WINDOW_MOVED: u32 = 0x205;
pub const SDL_EVENT_WINDOW_RESIZED: u32 = 0x206;
pub const SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED: u32 = 0x207;
pub const SDL_EVENT_WINDOW_MINIMIZED: u32 = 0x209;
pub const SDL_EVENT_WINDOW_MAXIMIZED: u32 = 0x20a;
pub const SDL_EVENT_WINDOW_RESTORED: u32 = 0x20b;
pub const SDL_EVENT_WINDOW_MOUSE_LEAVE: u32 = 0x20d;
pub const SDL_EVENT_WINDOW_FOCUS_GAINED: u32 = 0x20e;
pub const SDL_EVENT_WINDOW_FOCUS_LOST: u32 = 0x20f;
pub const SDL_EVENT_WINDOW_CLOSE_REQUESTED: u32 = 0x210;
pub const SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED: u32 = 0x214;
#[cfg(target_os = "linux")]
pub const SDL_EVENT_WINDOW_OCCLUDED: u32 = 0x216;
pub const SDL_EVENT_WINDOW_LAST: u32 = 0x21a;
pub const SDL_EVENT_KEY_DOWN: u32 = 0x300;
pub const SDL_EVENT_KEY_UP: u32 = 0x301;
pub const SDL_EVENT_TEXT_EDITING: u32 = 0x302;
pub const SDL_EVENT_TEXT_INPUT: u32 = 0x303;
pub const SDL_EVENT_MOUSE_MOTION: u32 = 0x400;
pub const SDL_EVENT_MOUSE_BUTTON_DOWN: u32 = 0x401;
pub const SDL_EVENT_MOUSE_BUTTON_UP: u32 = 0x402;
pub const SDL_EVENT_MOUSE_WHEEL: u32 = 0x403;
pub const SDL_EVENT_GAMEPAD_AXIS_MOTION: u32 = 0x650;
pub const SDL_EVENT_GAMEPAD_BUTTON_DOWN: u32 = 0x651;
pub const SDL_EVENT_GAMEPAD_BUTTON_UP: u32 = 0x652;
pub const SDL_EVENT_GAMEPAD_ADDED: u32 = 0x653;
pub const SDL_EVENT_GAMEPAD_REMOVED: u32 = 0x654;
pub const SDL_EVENT_FINGER_DOWN: u32 = 0x700;
pub const SDL_EVENT_FINGER_UP: u32 = 0x701;
pub const SDL_EVENT_FINGER_MOTION: u32 = 0x702;
pub const SDL_EVENT_FINGER_CANCELED: u32 = 0x703;
pub const SDL_EVENT_PINCH_BEGIN: u32 = 0x710;
pub const SDL_EVENT_PINCH_UPDATE: u32 = 0x711;
pub const SDL_EVENT_PINCH_END: u32 = 0x712;
pub const SDL_EVENT_DROP_FILE: u32 = 0x1000;
pub const SDL_EVENT_DROP_BEGIN: u32 = 0x1002;
pub const SDL_EVENT_DROP_COMPLETE: u32 = 0x1003;
pub const SDL_EVENT_DROP_POSITION: u32 = 0x1004;

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub struct SDL_Point {
    pub x: c_int,
    pub y: c_int,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub struct SDL_Rect {
    pub x: c_int,
    pub y: c_int,
    pub w: c_int,
    pub h: c_int,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub struct SDL_FRect {
    pub x: c_float,
    pub y: c_float,
    pub w: c_float,
    pub h: c_float,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub struct SDL_CameraSpec {
    pub format: SDL_PixelFormat,
    pub colorspace: u32,
    pub width: c_int,
    pub height: c_int,
    pub framerate_numerator: c_int,
    pub framerate_denominator: c_int,
}

#[repr(C)]
pub struct SDL_Surface {
    pub flags: u32,
    pub format: SDL_PixelFormat,
    pub w: c_int,
    pub h: c_int,
    pub pitch: c_int,
    pub pixels: *mut c_void,
    pub refcount: c_int,
    pub reserved: *mut c_void,
}

#[repr(C)]
pub struct SDL_DisplayMode {
    pub display_id: SDL_DisplayID,
    pub format: SDL_PixelFormat,
    pub w: c_int,
    pub h: c_int,
    pub pixel_density: c_float,
    pub refresh_rate: c_float,
    pub refresh_rate_numerator: c_int,
    pub refresh_rate_denominator: c_int,
    pub internal: *mut c_void,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_CommonEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_WindowEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub data1: i32,
    pub data2: i32,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_KeyboardEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub which: u32,
    pub scancode: SDL_Scancode,
    pub key: SDL_Keycode,
    pub mod_: SDL_Keymod,
    pub raw: u16,
    pub down: bool,
    pub repeat: bool,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_TextEditingEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub text: *const c_char,
    pub start: i32,
    pub length: i32,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_TextInputEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub text: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_MouseMotionEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub which: u32,
    pub state: u32,
    pub x: c_float,
    pub y: c_float,
    pub xrel: c_float,
    pub yrel: c_float,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_MouseButtonEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub which: u32,
    pub button: u8,
    pub down: bool,
    pub clicks: u8,
    pub padding: u8,
    pub x: c_float,
    pub y: c_float,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_MouseWheelEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub which: u32,
    pub x: c_float,
    pub y: c_float,
    pub direction: u32,
    pub mouse_x: c_float,
    pub mouse_y: c_float,
}

pub type SDL_TouchID = u64;
pub type SDL_FingerID = u64;
/// `SDL_TouchDeviceType`: a touch screen's fingers are where they touch.
pub const SDL_TOUCH_DEVICE_DIRECT: c_int = 0;

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_TouchFingerEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub touch_id: SDL_TouchID,
    pub finger_id: SDL_FingerID,
    pub x: c_float,
    pub y: c_float,
    pub dx: c_float,
    pub dy: c_float,
    pub pressure: c_float,
    pub window_id: SDL_WindowID,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_PinchFingerEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub scale: c_float,
    pub window_id: SDL_WindowID,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_DropEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub window_id: SDL_WindowID,
    pub x: c_float,
    pub y: c_float,
    pub source: *const c_char,
    pub data: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_GamepadDeviceEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub which: SDL_JoystickID,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_GamepadButtonEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub which: SDL_JoystickID,
    pub button: u8,
    pub down: bool,
    pub padding1: u8,
    pub padding2: u8,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct SDL_GamepadAxisEvent {
    pub event_type: u32,
    pub reserved: u32,
    pub timestamp: u64,
    pub which: SDL_JoystickID,
    pub axis: u8,
    pub padding1: u8,
    pub padding2: u8,
    pub padding3: u8,
    pub value: i16,
    pub padding4: u16,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub union SDL_Event {
    pub event_type: u32,
    pub common: SDL_CommonEvent,
    pub window: SDL_WindowEvent,
    pub key: SDL_KeyboardEvent,
    pub edit: SDL_TextEditingEvent,
    pub text: SDL_TextInputEvent,
    pub motion: SDL_MouseMotionEvent,
    pub button: SDL_MouseButtonEvent,
    pub wheel: SDL_MouseWheelEvent,
    pub tfinger: SDL_TouchFingerEvent,
    pub pinch: SDL_PinchFingerEvent,
    pub drop: SDL_DropEvent,
    pub gdevice: SDL_GamepadDeviceEvent,
    pub gbutton: SDL_GamepadButtonEvent,
    pub gaxis: SDL_GamepadAxisEvent,
    pub padding: [u8; 128],
}

pub type SDL_EventFilter = Option<unsafe extern "C" fn(*mut c_void, *mut SDL_Event) -> bool>;
pub type SDL_HitTest = Option<
    unsafe extern "C" fn(*mut SDL_Window, *const SDL_Point, *mut c_void) -> SDL_HitTestResult,
>;
pub type SDL_ClipboardDataCallback =
    Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut usize) -> *const c_void>;
pub type SDL_ClipboardCleanupCallback = Option<unsafe extern "C" fn(*mut c_void)>;

#[cfg(all(feature = "skia", target_os = "linux"))]
pub const SDL_WINDOW_OPENGL: SDL_WindowFlags = 0x0000_0002;
#[cfg(all(feature = "skia", target_os = "linux"))]
pub type SDL_GLContext = *mut c_void;

// SDL's EGL and GL calls, and what only a Wayland host reads.
#[cfg(all(feature = "skia", target_os = "linux"))]
unsafe extern "C" {
    pub fn SDL_GL_SetAttribute(attr: c_int, value: c_int) -> bool;
    pub fn SDL_GL_CreateContext(window: *mut SDL_Window) -> SDL_GLContext;
    pub fn SDL_GL_DestroyContext(context: SDL_GLContext) -> bool;
    pub fn SDL_GL_MakeCurrent(window: *mut SDL_Window, context: SDL_GLContext) -> bool;
    pub fn SDL_GL_SetSwapInterval(interval: c_int) -> bool;
    pub fn SDL_GL_SwapWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_GL_GetProcAddress(name: *const c_char) -> *mut c_void;
    pub fn SDL_EGL_GetProcAddress(name: *const c_char) -> *mut c_void;
    pub fn SDL_EGL_GetCurrentDisplay() -> *mut c_void;
    pub fn SDL_EGL_GetWindowSurface(window: *mut SDL_Window) -> *mut c_void;
    pub fn SDL_GetSystemTheme() -> c_int;
    pub fn SDL_GetKeyboardFocus() -> *mut SDL_Window;
    pub fn SDL_GetCurrentVideoDriver() -> *const c_char;
}

#[cfg(feature = "skia")]
unsafe extern "C" {
    pub fn SDL_GetError() -> *const c_char;
    pub fn SDL_free(mem: *mut c_void);

    pub fn SDL_SetHintWithPriority(
        name: *const c_char,
        value: *const c_char,
        priority: SDL_HintPriority,
    ) -> bool;
    pub fn SDL_Init(flags: u32) -> bool;
    pub fn SDL_InitSubSystem(flags: u32) -> bool;
    pub fn SDL_QuitSubSystem(flags: u32);
    pub fn SDL_Quit();

    pub fn SDL_GetTicksNS() -> u64;
    pub fn SDL_PollEvent(event: *mut SDL_Event) -> bool;
    pub fn SDL_PeepEvents(
        events: *mut SDL_Event,
        numevents: c_int,
        action: c_int,
        min_type: u32,
        max_type: u32,
    ) -> c_int;
    pub fn SDL_AddEventWatch(filter: SDL_EventFilter, userdata: *mut c_void) -> bool;
    pub fn SDL_RemoveEventWatch(filter: SDL_EventFilter, userdata: *mut c_void);
    pub fn SDL_PushEvent(event: *mut SDL_Event) -> bool;

    pub fn SDL_CreateWindow(
        title: *const c_char,
        w: c_int,
        h: c_int,
        flags: SDL_WindowFlags,
    ) -> *mut SDL_Window;
    pub fn SDL_CreatePopupWindow(
        parent: *mut SDL_Window,
        offset_x: c_int,
        offset_y: c_int,
        w: c_int,
        h: c_int,
        flags: SDL_WindowFlags,
    ) -> *mut SDL_Window;
    pub fn SDL_DestroyWindow(window: *mut SDL_Window);
    pub fn SDL_GetWindowID(window: *mut SDL_Window) -> SDL_WindowID;
    pub fn SDL_GetWindowFlags(window: *mut SDL_Window) -> SDL_WindowFlags;
    pub fn SDL_GetWindowSize(window: *mut SDL_Window, w: *mut c_int, h: *mut c_int) -> bool;
    pub fn SDL_GetWindowSizeInPixels(window: *mut SDL_Window, w: *mut c_int, h: *mut c_int)
    -> bool;
    pub fn SDL_SetWindowSize(window: *mut SDL_Window, w: c_int, h: c_int) -> bool;
    pub fn SDL_GetWindowPosition(window: *mut SDL_Window, x: *mut c_int, y: *mut c_int) -> bool;
    pub fn SDL_SetWindowPosition(window: *mut SDL_Window, x: c_int, y: c_int) -> bool;
    pub fn SDL_GetWindowTitle(window: *mut SDL_Window) -> *const c_char;
    pub fn SDL_SetWindowTitle(window: *mut SDL_Window, title: *const c_char) -> bool;
    pub fn SDL_SetWindowParent(window: *mut SDL_Window, parent: *mut SDL_Window) -> bool;
    pub fn SDL_SetWindowModal(window: *mut SDL_Window, modal: bool) -> bool;
    pub fn SDL_SetWindowHitTest(
        window: *mut SDL_Window,
        callback: SDL_HitTest,
        callback_data: *mut c_void,
    ) -> bool;
    pub fn SDL_MinimizeWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_MaximizeWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_RestoreWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_SetWindowFullscreen(window: *mut SDL_Window, fullscreen: bool) -> bool;
    pub fn SDL_ShowWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_HideWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_RaiseWindow(window: *mut SDL_Window) -> bool;
    pub fn SDL_GetWindowProperties(window: *mut SDL_Window) -> SDL_PropertiesID;
    pub fn SDL_GetPointerProperty(
        props: SDL_PropertiesID,
        name: *const c_char,
        default_value: *mut c_void,
    ) -> *mut c_void;

    pub fn SDL_GetDisplayForWindow(window: *mut SDL_Window) -> SDL_DisplayID;
    pub fn SDL_GetDisplayBounds(display_id: SDL_DisplayID, rect: *mut SDL_Rect) -> bool;
    pub fn SDL_GetDisplayUsableBounds(display_id: SDL_DisplayID, rect: *mut SDL_Rect) -> bool;
    pub fn SDL_GetWindowSafeArea(window: *mut SDL_Window, rect: *mut SDL_Rect) -> bool;
    pub fn SDL_GetTouchDeviceType(touch_id: SDL_TouchID) -> c_int;
    pub fn SDL_GetWindowDisplayScale(window: *mut SDL_Window) -> c_float;
    pub fn SDL_GetCurrentDisplayMode(display_id: SDL_DisplayID) -> *const SDL_DisplayMode;

    pub fn SDL_Metal_CreateView(window: *mut SDL_Window) -> SDL_MetalView;
    pub fn SDL_Metal_DestroyView(view: SDL_MetalView);
    pub fn SDL_Metal_GetLayer(view: SDL_MetalView) -> *mut c_void;

    pub fn SDL_GetMouseFocus() -> *mut SDL_Window;
    pub fn SDL_GetMouseState(x: *mut c_float, y: *mut c_float) -> u32;
    pub fn SDL_GetGlobalMouseState(x: *mut c_float, y: *mut c_float) -> u32;
    pub fn SDL_CaptureMouse(enabled: bool) -> bool;
    pub fn SDL_SetWindowRelativeMouseMode(window: *mut SDL_Window, enabled: bool) -> bool;
    pub fn SDL_GetModState() -> SDL_Keymod;
    pub fn SDL_GetKeyName(key: SDL_Keycode) -> *const c_char;
    pub fn SDL_GetKeyFromScancode(
        scancode: SDL_Scancode,
        modstate: SDL_Keymod,
        key_event: bool,
    ) -> SDL_Keycode;

    pub fn SDL_StartTextInput(window: *mut SDL_Window) -> bool;
    pub fn SDL_StartTextInputWithProperties(
        window: *mut SDL_Window,
        props: SDL_PropertiesID,
    ) -> bool;
    pub fn SDL_CreateProperties() -> SDL_PropertiesID;
    pub fn SDL_DestroyProperties(props: SDL_PropertiesID);
    pub fn SDL_SetNumberProperty(props: SDL_PropertiesID, name: *const c_char, value: i64) -> bool;
    pub fn SDL_SetBooleanProperty(
        props: SDL_PropertiesID,
        name: *const c_char,
        value: bool,
    ) -> bool;
    pub fn SDL_StopTextInput(window: *mut SDL_Window) -> bool;
    pub fn SDL_TextInputActive(window: *mut SDL_Window) -> bool;
    pub fn SDL_SetTextInputArea(
        window: *mut SDL_Window,
        rect: *const SDL_Rect,
        cursor: c_int,
    ) -> bool;

    pub fn SDL_OpenGamepad(instance_id: SDL_JoystickID) -> *mut SDL_Gamepad;
    pub fn SDL_GetGamepadGUIDForID(instance_id: SDL_JoystickID) -> SDL_GUID;
    pub fn SDL_CloseGamepad(gamepad: *mut SDL_Gamepad);

    pub fn SDL_CreateSystemCursor(id: SDL_SystemCursor) -> *mut SDL_Cursor;
    pub fn SDL_CreateColorCursor(
        surface: *mut SDL_Surface,
        hot_x: c_int,
        hot_y: c_int,
    ) -> *mut SDL_Cursor;
    pub fn SDL_DestroyCursor(cursor: *mut SDL_Cursor);
    pub fn SDL_GetDefaultCursor() -> *mut SDL_Cursor;
    pub fn SDL_GetCursor() -> *mut SDL_Cursor;
    pub fn SDL_SetCursor(cursor: *mut SDL_Cursor) -> bool;
    pub fn SDL_ShowCursor() -> bool;
    pub fn SDL_HideCursor() -> bool;

    pub fn SDL_CreateSurfaceFrom(
        width: c_int,
        height: c_int,
        format: SDL_PixelFormat,
        pixels: *mut c_void,
        pitch: c_int,
    ) -> *mut SDL_Surface;
    pub fn SDL_ConvertSurface(
        surface: *mut SDL_Surface,
        format: SDL_PixelFormat,
    ) -> *mut SDL_Surface;
    pub fn SDL_DestroySurface(surface: *mut SDL_Surface);

    pub fn SDL_HasClipboardText() -> bool;
    pub fn SDL_GetClipboardText() -> *mut c_char;
    pub fn SDL_SetClipboardText(text: *const c_char) -> bool;
    pub fn SDL_HasClipboardData(mime_type: *const c_char) -> bool;
    pub fn SDL_GetClipboardData(mime_type: *const c_char, size: *mut usize) -> *mut c_void;
    pub fn SDL_SetClipboardData(
        callback: SDL_ClipboardDataCallback,
        cleanup: SDL_ClipboardCleanupCallback,
        userdata: *mut c_void,
        mime_types: *const *const c_char,
        num_mime_types: usize,
    ) -> bool;
    pub fn SDL_ClearClipboardData() -> bool;

    pub fn SDL_GetCameras(count: *mut c_int) -> *mut SDL_CameraID;
    pub fn SDL_GetCameraSupportedFormats(
        instance_id: SDL_CameraID,
        count: *mut c_int,
    ) -> *mut *mut SDL_CameraSpec;
    pub fn SDL_OpenCamera(
        instance_id: SDL_CameraID,
        spec: *const SDL_CameraSpec,
    ) -> *mut SDL_Camera;
    /// 1 allowed, 0 not decided, -1 refused.
    pub fn SDL_GetCameraPermissionState(camera: *mut SDL_Camera) -> c_int;
    pub fn SDL_CloseCamera(camera: *mut SDL_Camera);
    pub fn SDL_AcquireCameraFrame(
        camera: *mut SDL_Camera,
        timestamp_ns: *mut u64,
    ) -> *mut SDL_Surface;
    pub fn SDL_ReleaseCameraFrame(camera: *mut SDL_Camera, frame: *mut SDL_Surface);
}

#[cfg(feature = "skia")]
pub fn sdl_error() -> String {
    unsafe {
        let ptr = SDL_GetError();
        if ptr.is_null() {
            "SDL error".to_string()
        } else {
            CStr::from_ptr(ptr).to_string_lossy().into_owned()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, offset_of, size_of};

    #[test]
    fn sdl3_abi_struct_layouts_match_pinned_3_4_16_headers() {
        assert_eq!(size_of::<SDL_Event>(), 128);
        assert_eq!(align_of::<SDL_Event>(), 8);
        assert_eq!(offset_of!(SDL_CommonEvent, timestamp), 8);
        assert_eq!(offset_of!(SDL_WindowEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_WindowEvent, data1), 20);
        assert_eq!(offset_of!(SDL_WindowEvent, data2), 24);
        assert_eq!(offset_of!(SDL_KeyboardEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_KeyboardEvent, which), 20);
        assert_eq!(offset_of!(SDL_KeyboardEvent, scancode), 24);
        assert_eq!(offset_of!(SDL_KeyboardEvent, key), 28);
        assert_eq!(offset_of!(SDL_KeyboardEvent, mod_), 32);
        assert_eq!(offset_of!(SDL_KeyboardEvent, raw), 34);
        assert_eq!(offset_of!(SDL_KeyboardEvent, down), 36);
        assert_eq!(offset_of!(SDL_KeyboardEvent, repeat), 37);
        assert_eq!(offset_of!(SDL_TextEditingEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_TextEditingEvent, text), 24);
        assert_eq!(offset_of!(SDL_TextEditingEvent, start), 32);
        assert_eq!(offset_of!(SDL_TextEditingEvent, length), 36);
        assert_eq!(offset_of!(SDL_TextInputEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_TextInputEvent, text), 24);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, state), 24);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, x), 28);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, y), 32);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, xrel), 36);
        assert_eq!(offset_of!(SDL_MouseMotionEvent, yrel), 40);
        assert_eq!(offset_of!(SDL_MouseButtonEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_MouseButtonEvent, button), 24);
        assert_eq!(offset_of!(SDL_MouseButtonEvent, down), 25);
        assert_eq!(offset_of!(SDL_MouseButtonEvent, x), 28);
        assert_eq!(offset_of!(SDL_MouseButtonEvent, y), 32);
        assert_eq!(offset_of!(SDL_MouseWheelEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_MouseWheelEvent, x), 24);
        assert_eq!(offset_of!(SDL_MouseWheelEvent, y), 28);
        assert_eq!(offset_of!(SDL_MouseWheelEvent, mouse_x), 36);
        assert_eq!(offset_of!(SDL_MouseWheelEvent, mouse_y), 40);
        assert_eq!(offset_of!(SDL_PinchFingerEvent, scale), 16);
        assert_eq!(offset_of!(SDL_PinchFingerEvent, window_id), 20);
        assert_eq!(offset_of!(SDL_DropEvent, window_id), 16);
        assert_eq!(offset_of!(SDL_DropEvent, x), 20);
        assert_eq!(offset_of!(SDL_DropEvent, y), 24);
        assert_eq!(offset_of!(SDL_DropEvent, source), 32);
        assert_eq!(offset_of!(SDL_DropEvent, data), 40);
        assert_eq!(offset_of!(SDL_GamepadDeviceEvent, which), 16);
        assert_eq!(offset_of!(SDL_GamepadButtonEvent, which), 16);
        assert_eq!(offset_of!(SDL_GamepadButtonEvent, button), 20);
        assert_eq!(offset_of!(SDL_GamepadAxisEvent, which), 16);
        assert_eq!(offset_of!(SDL_GamepadAxisEvent, axis), 20);
        assert_eq!(offset_of!(SDL_GamepadAxisEvent, value), 24);

        assert_eq!(size_of::<SDL_Surface>(), 48);
        assert_eq!(align_of::<SDL_Surface>(), 8);
        assert_eq!(offset_of!(SDL_Surface, flags), 0);
        assert_eq!(offset_of!(SDL_Surface, format), 4);
        assert_eq!(offset_of!(SDL_Surface, w), 8);
        assert_eq!(offset_of!(SDL_Surface, h), 12);
        assert_eq!(offset_of!(SDL_Surface, pitch), 16);
        assert_eq!(offset_of!(SDL_Surface, pixels), 24);

        assert_eq!(size_of::<SDL_CameraSpec>(), 24);
        assert_eq!(align_of::<SDL_CameraSpec>(), 4);
        assert_eq!(offset_of!(SDL_CameraSpec, width), 8);
        assert_eq!(offset_of!(SDL_CameraSpec, height), 12);

        assert_eq!(size_of::<SDL_DisplayMode>(), 40);
        assert_eq!(align_of::<SDL_DisplayMode>(), 8);
        assert_eq!(offset_of!(SDL_DisplayMode, refresh_rate), 20);
    }
}

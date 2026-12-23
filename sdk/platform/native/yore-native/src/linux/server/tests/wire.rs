//! A Wayland client that writes its own messages, so it can say what no
//! library would, and the server it talks to: no display, no GPU.

use std::collections::HashMap;
use std::io::{ErrorKind, IoSlice, IoSliceMut};
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, BorrowedFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Once};

use smithay::reexports::rustix::cmsg_space;
use smithay::reexports::rustix::net::{
    RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, SendAncillaryBuffer,
    SendAncillaryMessage, SendFlags, recvmsg, sendmsg,
};

use super::super::{Kept, Keys, Server};

pub fn server() -> Server {
    static FOLDER: Once = Once::new();
    FOLDER.call_once(|| {
        let folder = std::env::temp_dir().join(format!("yore-wire-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        // Safety: no test reads it before a server of its own is made here.
        unsafe { std::env::set_var("XDG_RUNTIME_DIR", folder) };
    });
    Server::start(std::ptr::null_mut(), (800, 600), 1.0, Arc::new(Keys::new()))
        .unwrap()
        .0
}

/// What an argument of a request is.
#[derive(Clone, Copy)]
pub enum Say<'a> {
    Number(i32),
    Object(u32),
    Text(&'a str),
}

pub struct Heard {
    pub object: u32,
    pub opcode: u16,
    pub body: Vec<u8>,
}

impl Heard {
    pub fn number(&self, index: usize) -> u32 {
        let at = index * 4;
        u32::from_ne_bytes(self.body[at..at + 4].try_into().unwrap())
    }
}

pub struct Wire {
    socket: UnixStream,
    next: u32,
    unread: Vec<u8>,
    pub heard: Vec<Heard>,
    pub fds: Vec<OwnedFd>,
    globals: HashMap<String, (u32, u32)>,
}

const DISPLAY: u32 = 1;
const REGISTRY: u32 = 2;

impl Wire {
    pub fn connect(server: &mut Server) -> Self {
        Self::connect_as(server, Kept::Not)
    }

    pub fn connect_as(server: &mut Server, kept: Kept) -> Self {
        let (ours, theirs) = UnixStream::pair().unwrap();
        ours.set_nonblocking(true).unwrap();
        server.state.admit(theirs, kept).unwrap();
        let mut wire = Self {
            socket: ours,
            next: 3,
            unread: Vec::new(),
            heard: Vec::new(),
            fds: Vec::new(),
            globals: HashMap::new(),
        };
        wire.say(DISPLAY, 1, &[Say::Object(REGISTRY)]);
        wire.talk(server);
        for heard in std::mem::take(&mut wire.heard) {
            if (heard.object, heard.opcode) == (REGISTRY, 0) {
                let length = heard.number(1) as usize;
                let name = String::from_utf8(heard.body[8..8 + length - 1].to_vec()).unwrap();
                let version = heard.number(2 + length.div_ceil(4));
                wire.globals.insert(name, (heard.number(0), version));
            }
        }
        wire
    }

    pub fn id(&mut self) -> u32 {
        self.next += 1;
        self.next - 1
    }

    pub fn say(&mut self, object: u32, opcode: u16, arguments: &[Say<'_>]) {
        self.say_with(object, opcode, arguments, &[]);
    }

    /// Descriptors go beside a message: their place among the arguments does
    /// not show in it.
    pub fn say_with(
        &mut self,
        object: u32,
        opcode: u16,
        arguments: &[Say<'_>],
        fds: &[BorrowedFd<'_>],
    ) {
        let mut body = Vec::new();
        for argument in arguments {
            match argument {
                Say::Number(number) => body.extend(number.to_ne_bytes()),
                Say::Object(id) => body.extend(id.to_ne_bytes()),
                Say::Text(text) => {
                    body.extend((text.len() as u32 + 1).to_ne_bytes());
                    body.extend(text.as_bytes());
                    body.push(0);
                    body.resize(body.len().next_multiple_of(4), 0);
                }
            }
        }
        let mut message = object.to_ne_bytes().to_vec();
        message.extend((((body.len() as u32 + 8) << 16) | u32::from(opcode)).to_ne_bytes());
        message.extend(body);
        let mut space = [MaybeUninit::uninit(); cmsg_space!(ScmRights(2))];
        let mut beside = SendAncillaryBuffer::new(&mut space);
        if !fds.is_empty() {
            assert!(beside.push(SendAncillaryMessage::ScmRights(fds)));
        }
        let sent = sendmsg(
            self.socket.as_fd(),
            &[IoSlice::new(&message)],
            &mut beside,
            SendFlags::NOSIGNAL,
        );
        // One that was thrown out has nobody to talk to any more.
        if let Ok(length) = sent {
            assert_eq!(length, message.len());
        }
    }

    /// Lets the server hear everything, and hears its answers.
    pub fn talk(&mut self, server: &mut Server) {
        for _ in 0..4 {
            server.dispatch().unwrap();
        }
        self.listen();
    }

    pub fn listen(&mut self) {
        loop {
            let mut bytes = [0; 65536];
            let mut space = [MaybeUninit::uninit(); cmsg_space!(ScmRights(28))];
            let mut beside = RecvAncillaryBuffer::new(&mut space);
            let got = recvmsg(
                self.socket.as_fd(),
                &mut [IoSliceMut::new(&mut bytes)],
                &mut beside,
                RecvFlags::CMSG_CLOEXEC,
            );
            for message in beside.drain() {
                if let RecvAncillaryMessage::ScmRights(fds) = message {
                    self.fds.extend(fds);
                }
            }
            match got {
                Ok(got) if got.bytes > 0 => self.unread.extend(&bytes[..got.bytes]),
                Ok(_) => break,
                Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                Err(_) => break,
            }
        }
        while self.unread.len() >= 8 {
            let word = |at: usize| u32::from_ne_bytes(self.unread[at..at + 4].try_into().unwrap());
            let (object, second) = (word(0), word(4));
            let length = (second >> 16) as usize;
            if self.unread.len() < length {
                break;
            }
            let message: Vec<u8> = self.unread.drain(..length).collect();
            self.heard.push(Heard {
                object,
                opcode: second as u16,
                body: message[8..].to_vec(),
            });
        }
    }

    pub fn bind(&mut self, interface: &str) -> u32 {
        self.bind_at(interface, u32::MAX)
    }

    /// As a program that knows `newest` of it and no more.
    pub fn bind_at(&mut self, interface: &str, newest: u32) -> u32 {
        let (name, version) = self.globals[interface];
        let version = version.min(newest);
        let id = self.id();
        self.say(
            REGISTRY,
            0,
            &[
                Say::Object(name),
                Say::Text(interface),
                Say::Object(version),
                Say::Object(id),
            ],
        );
        id
    }

    /// What the last request was refused for: the object and its error.
    pub fn refused(&self) -> Option<(u32, u32)> {
        self.heard
            .iter()
            .find(|heard| (heard.object, heard.opcode) == (DISPLAY, 0))
            .map(|heard| (heard.number(0), heard.number(1)))
    }

    /// Whether the server still answers this client.
    pub fn is_answered(&mut self, server: &mut Server) -> bool {
        let callback = self.id();
        self.say(DISPLAY, 0, &[Say::Object(callback)]);
        self.talk(server);
        self.heard.iter().any(|heard| heard.object == callback)
    }

    pub fn count(&self, object: u32, opcode: u16) -> usize {
        self.heard
            .iter()
            .filter(|heard| (heard.object, heard.opcode) == (object, opcode))
            .count()
    }
}

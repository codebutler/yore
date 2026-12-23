//! A socket whose errors stay its own. One that comes out of a source comes
//! out of the whole loop, and would end the desktop; a program can cause one
//! (a sandbox's socket that is none).

use std::io;

use smithay::reexports::calloop::{
    EventSource, Poll, PostAction, Readiness, Result as LoopResult, Token, TokenFactory,
};

pub struct Contained<S> {
    source: S,
    /// Whose socket it is.
    of: &'static str,
    /// It stays whatever happens to it.
    lasting: bool,
    /// The last time went wrong too, and has been told of.
    told: bool,
}

impl<S> Contained<S> {
    pub fn new(source: S, of: &'static str, lasting: bool) -> Self {
        Self {
            source,
            of,
            lasting,
            told: false,
        }
    }
}

/// Whether there is nothing wrong with the socket itself: there were no
/// descriptors or memory left, or who connected has gone again.
fn passes(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(libc::EMFILE | libc::ENFILE | libc::ENOBUFS | libc::ENOMEM | libc::ECONNABORTED)
    )
}

impl<S: EventSource<Error = io::Error>> EventSource for Contained<S> {
    type Event = S::Event;
    type Metadata = S::Metadata;
    type Ret = S::Ret;
    type Error = io::Error;

    fn process_events<F>(
        &mut self,
        readiness: Readiness,
        token: Token,
        callback: F,
    ) -> io::Result<PostAction>
    where
        F: FnMut(Self::Event, &mut Self::Metadata) -> Self::Ret,
    {
        match self.source.process_events(readiness, token, callback) {
            Ok(action) => {
                self.told = false;
                Ok(action)
            }
            Err(error) => {
                let stays = self.lasting || passes(&error);
                if !std::mem::replace(&mut self.told, true) {
                    let end = if stays { "" } else { ", and is closed" };
                    eprintln!("[wayland] {} takes no program in{end}: {error}", self.of);
                }
                Ok(if stays {
                    PostAction::Continue
                } else {
                    PostAction::Remove
                })
            }
        }
    }

    fn register(&mut self, poll: &mut Poll, tokens: &mut TokenFactory) -> LoopResult<()> {
        self.source.register(poll, tokens)
    }

    fn reregister(&mut self, poll: &mut Poll, tokens: &mut TokenFactory) -> LoopResult<()> {
        self.source.reregister(poll, tokens)
    }

    fn unregister(&mut self, poll: &mut Poll) -> LoopResult<()> {
        self.source.unregister(poll)
    }
}

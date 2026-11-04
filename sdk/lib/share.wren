// A program's YoreLink session, as cells: `import "lib/share" for Share`.
//
// A Share hosts a session (or joins one with an invite) and keeps what a
// formula wants to follow as std/signal cells — `state`, `canEdit`, the
// `members` — updated from the session's events, so a status line bound to
// `share.state.value` follows the host arriving and leaving (plan
// 2026-10-01-f16-reactive-binding-design.md § 7.5, § 14.3). Its shared
// lists are the session's own (net/yorelink's SharedList): a lib/store
// Store mirrors its records through one with `store.share(share, "items")`.
// In Wrench a Share is a component in a form's tray (hosting on Run, or
// joining with the invite in its Invite row); in code it is made like any
// object. Documented in docs/wren/desktop/share.md.

import "main" for Ensure
import "std/signal" for Signal, Computed
import "net/yorelink" for YoreLink

class Share {
  // Starts a session this program hosts, named for the people who join.
  construct host(name as String) {
    Ensure.string(name, "name")
    init_(YoreLink.host({"name": name}))
  }
  // Joins the session an invite opens.
  construct join(invite as String) {
    Ensure.string(invite, "invite")
    init_(YoreLink.join(invite))
  }
  // Hosts a session called name, or joins one when invite is given (a
  // tray Share: its Invite row empty hosts, filled joins).
  static open(name as String, invite as String or Null) as Share {
    if (invite is String && invite.trim() != "") return Share.join(invite.trim())
    return Share.host(name)
  }
  init_(session) {
    _session = session
    _state = Signal.new(session.state)
    _canEdit = Signal.new(session.canEdit)
    _members = Signal.new(session.members())
    _hostName = Signal.new(session.hostName)
    var self = this
    session.onStatusChange {|e| self.statusChanged_(e) }
    session.onMembersChange {|e| self.membersChanged_() }
  }
  statusChanged_(status) {
    Signal.batch {
      _state.set(status.state)
      _canEdit.set(_session.canEdit)
      _hostName.set(status.hostName)
      _members.set(_session.members())
    }
  }
  membersChanged_() { _members.set(_session.members()) }

  // The session itself (its maps, texts, `leave`).
  session as Session { _session }
  // The invite that joins this session: pass it on to the people you want in.
  invite as String { _session.invite }
  // "host" when this program started the session, "peer" when it joined one.
  role as String { _session.role }
  // The session's name, as its host gave it.
  name as String { _session.name }
  // "connecting", "connected", "disconnected" or "left", as a cell a
  // formula follows.
  state as Signal(of String) { _state }
  // Whether this program may change the session's values now (the host
  // always; a peer once the host is there), as a cell.
  canEdit as Signal(of Bool) { _canEdit }
  // Who is in the session, the user first, as a cell.
  members as Signal(of List(of SessionMember)) { _members }
  // The host's screen name once they have proved who they are, as a cell.
  hostName as Signal(of String) { _hostName }
  // How many people are in it, the user included (live when read in a formula).
  memberCount as Num { _members.value.count }
  // The shared list called name (the same one for everyone in the session).
  list(name as String) as SharedList {
    Ensure.string(name, "name")
    return _session.list(name)
  }
  // The shared map called name.
  map(name as String) as SharedMap {
    Ensure.string(name, "name")
    return _session.map(name)
  }
  // The shared text called name.
  text(name as String) as SharedText {
    Ensure.string(name, "name")
    return _session.text(name)
  }
  // Shows the session's invite window on the program's window: who is
  // here, Copy link, and Stop or Leave (which leaves the session).
  showInvite() as Null { _session.showInvite() }
  // Hides the invite window.
  hideInvite() as Null { _session.hideInvite() }
  // Leaves the session: its values stop changing here, and the others see you go.
  leave() as Null { _session.leave() }
  toString as String { "Share(%(_session.role), %(_state.value))" }
}

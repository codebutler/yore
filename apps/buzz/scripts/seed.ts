// First-launch seed scripts written to /Home/Library/Buzz/Scripts/ if
// the dir is empty. Subsequent launches don't touch these files — the
// user can edit / delete / rename freely without us clobbering. The
// five demo the v1 surface: aliases (slap/dice/8ball), event handlers
// (greet/highlight), and the canonical mIRC nostalgia (the trout).

const SLAP = `import "buzz" for Chat

Chat.alias("slap") {
  var target = Chat.arg(0)
  if (target == "") target = "themselves"
  Chat.action(Chat.chan, "slaps %(target) around a bit with a large trout")
}
`;

const DICE = `import "buzz" for Chat, Sys

Chat.alias("roll") {
  var spec = Chat.arg(0)
  if (spec == "") spec = "1d6"
  var parts = spec.split("d")
  var n = Num.fromString(parts[0])
  var sides = Num.fromString(parts[1])
  var total = 0
  for (i in 1..n) total = total + Sys.random(1, sides)
  Chat.msg(Chat.chan, "%(Chat.me) rolled %(spec): %(total)")
}
`;

const EIGHTBALL = `import "buzz" for Chat, Sys

var ANSWERS = [
  "It is certain.", "Reply hazy, try again.", "Don't count on it.",
  "Outlook good.", "My sources say no.", "Cannot predict now.",
  "Yes, definitely.", "Very doubtful.", "Concentrate and ask again."
]

Chat.alias("8ball") {
  if (Chat.argCount == 0) {
    Chat.msg(Chat.chan, "ask a question first")
    return
  }
  var pick = ANSWERS[Sys.random(0, ANSWERS.count - 1)]
  Chat.msg(Chat.chan, "[8ball] %(pick)")
}
`;

const GREET = `import "buzz" for Chat

Chat.on("join") {
  Chat.msg(Chat.chan, "welcome, %(Chat.nick)")
}
`;

const HIGHLIGHT = `import "buzz" for Chat, Sys

Chat.on("text") {
  if (Chat.text.contains(Chat.me)) {
    Chat.flash(Chat.chan)
    Sys.beep()
  }
}
`;

// /remind <seconds> <message> — one-shot timer that echoes back later.
const REMIND = `import "buzz" for Chat, Sys

Chat.alias("remind") {
  var secs = Num.fromString(Chat.arg(0))
  if (secs == null || secs <= 0) {
    Chat.echo(Chat.chan, "usage: /remind <seconds> <message>")
    return
  }
  var chan = Chat.chan
  var msg = ""
  for (i in 1...Chat.argCount) {
    if (i > 1) msg = msg + " "
    msg = msg + Chat.arg(i)
  }
  Chat.echo(chan, "ok, reminding you in %(secs)s")
  Sys.timer(secs * 1000) {
    Chat.echo(chan, "reminder: %(msg)")
    Sys.beep()
  }
}
`;

// /seen — counts how many messages you've sent, persisted across restarts.
const SEEN = `import "buzz" for Chat, Storage

Chat.on("input") {
  var n = Storage.get("count")
  if (n == null) n = 0
  Storage.set("count", n + 1)
}

Chat.alias("seen") {
  var n = Storage.get("count")
  if (n == null) n = 0
  Chat.echo(Chat.chan, "you've sent %(n) messages")
}
`;

export const SEED_SCRIPTS = {
  "slap.wren": SLAP,
  "dice.wren": DICE,
  "8ball.wren": EIGHTBALL,
  "greet.wren": GREET,
  "highlight.wren": HIGHLIGHT,
  "remind.wren": REMIND,
  "seen.wren": SEEN,
};

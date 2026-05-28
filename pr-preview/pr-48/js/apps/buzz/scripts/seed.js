// First-launch seed scripts written to /Home/Library/Buzz/Scripts/ if
// the dir is empty. Subsequent launches don't touch these files — the
// user can edit / delete / rename freely without us clobbering. The
// five demo the v1 surface: aliases (slap/dice/8ball), event handlers
// (greet/highlight), and the canonical mIRC nostalgia (the trout).

const SLAP = `Chat.alias("slap") {
  var target = Chat.arg(0)
  if (target == "") target = "themselves"
  Chat.action(Chat.chan, "slaps %(target) around a bit with a large trout")
}
`;

const DICE = `Chat.alias("roll") {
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

const EIGHTBALL = `var ANSWERS = [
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

const GREET = `Chat.on("join") {
  Chat.msg(Chat.chan, "welcome, %(Chat.nick)")
}
`;

const HIGHLIGHT = `Chat.on("text") {
  if (Chat.text.contains(Chat.me)) {
    Sys.print("highlighted by %(Chat.nick) in %(Chat.chan): %(Chat.text)")
  }
}
`;

export const SEED_SCRIPTS = {
  "slap.wren": SLAP,
  "dice.wren": DICE,
  "8ball.wren": EIGHTBALL,
  "greet.wren": GREET,
  "highlight.wren": HIGHLIGHT,
};

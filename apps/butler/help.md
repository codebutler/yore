# Butler

An AI assistant — ask it questions and it can answer, or open apps and do
things for you.

## Using it

- Type a request and Butler replies. Ask a question, or ask it to do
  something on the desktop — like opening an app.
- Butler appears as an on-screen character that can speak its replies out
  loud, show what it's thinking, and gesture or move around the screen.

## What it can do

- Answer questions in plain language.
- Launch apps and carry out actions across the desktop on your behalf.
- Offer unsolicited Clippy-style tips when you're idle — a meeting starting
  soon, going offline in Mail, or help with the document you're writing.
  Tips appear as a short question with clickable choices (including "get help",
  which starts a tool-using chat turn). Check **Don't show me this tip again**
  to silence that tip; Esc dismisses. Toggle under Settings → Proactive tips.

## Its model

Butler thinks with a language model that runs on your own computer; nothing you
say to it is sent to a company that runs it. Choose one under Settings. A model is a
large file and is installed the first time it is needed. A larger one understands
more and is slower.

What Butler does with your apps is another matter: a page it opens in Surf is on the
web, and a model from somebody you do not know could put what you said into its
address. Choose models you trust.

In a browser the model needs WebGPU. In Yore on Linux it runs on the processor:
Settings lists only the models your computer has the memory for, and those of
Ollama, if you have it running. Where Linux has no Landlock, which keeps a model
apart from your files, only Ollama's are offered. A model nobody has asked anything
for ten minutes is put away, and Butler dozes until you talk to it again.

## Scripting

Butler exposes its character as a set of verbs — `play` an animation,
`speak` or `think` a line, `moveTo` / `gestureAt` a point, `stop`, and
`animations` to list the available animations. See the
[Scripting Reference](help://scripting-ref).

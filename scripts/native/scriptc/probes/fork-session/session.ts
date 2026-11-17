type Ask = { n: number };

process.on("message", (message: Ask) => {
  if (!process.send) throw new Error("Fork session has no parent IPC channel");
  process.send({ doubled: message.n * 2, argv: process.argv[2] ?? "" });
  process.disconnect();
});

type Ask = { n: number };

process.on("message", (message: Ask) => {
  process.send!({ doubled: message.n * 2, argv: process.argv[2] ?? "" });
  process.disconnect();
});

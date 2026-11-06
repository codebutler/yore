import { createScriptcIdentity } from "../../identity.ts";
import { scriptcSqliteFileHost } from "../../sqlite.ts";
import { exerciseIdentity } from "./scenario.ts";
const root = process.argv[2];
if (!root) throw new Error("Pass an explicit existing profile directory");
await exerciseIdentity(
  scriptcSqliteFileHost,
  root,
  process.argv[3] === "read",
  createScriptcIdentity(root),
);

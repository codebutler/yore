# Security

Control which apps **scripts** are allowed to control on this computer.

## Script permissions

When a script first tries to control an app — launching it, quitting it, or
sending it commands — you're asked to allow or deny it. (Read-only queries
never prompt.)

- **Always** — scripts may control the app without asking again.
- **Never** — scripts are always denied for the app.
- **Ask** — forgets the saved choice; the next attempt prompts again.

Apps only appear in the list after a script has asked about them at least
once. Choosing **Once** in the prompt allows that script run without saving
anything, so it won't appear here.

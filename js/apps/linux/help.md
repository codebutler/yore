# Linux

A real Linux system running in your browser. It boots a BusyBox userland on
a genuine Linux kernel and gives you a terminal to work in.

## Using it

- Type standard shell commands at the prompt, just like any Linux terminal.
- BusyBox provides the common Unix utilities (`ls`, `cat`, `cd`, and so on).

## The /mnt/yore mount

Your desktop's files are available inside Linux at `/mnt/yore`, shared over
the 9P protocol. This lets you read and work with the same files you see in
the rest of the system from the Linux command line.

This is an advanced tool aimed at people comfortable with a Unix shell.

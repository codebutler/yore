# Power

Power chooses what the computer does while nobody is using it.

## Screen

**Turn the screen off after** is how long the desktop waits before the screen
goes off. Ten minutes is usual. A key, a press or a move of the pointer lights
it again, and does nothing else.

The screen stays on while a program asks for it, as a film player does.

A screen that has been off for a minute is locked, and asks for your password.
**Screen Saver** has the choice not to be asked.

## On battery

**Go to sleep after** is how long a computer that runs on its battery waits
before it sleeps. It is **Never** until you choose. A computer that is plugged
in does not go to sleep by itself.

A program can keep the computer awake while it does something that must not
stop, such as installing an update.

## Now

**Shut Down…** in the Start menu turns the computer off, starts it again, or
puts it to sleep at once. Programs are asked to close first, so you can save
your work. If a program asks you to wait, you are told which, and why.

The power button and the lid do what the system's own settings say
(`/etc/systemd/logind.conf`): usually the button turns the computer off, and
closing the lid puts it to sleep.

# Software Update

Software Update keeps Yore and everything else on this computer current. An icon
in the tray says when updates are available.

- **Check Now** looks for updates.
- **Update All** installs them. You may be asked for a password.
- **Stop** ends an update that has not begun to change anything.
- **Show Details** has every word of what was done, in the words of `pacman`, the
  program that does it.
- **Go Back…** puts the version of Yore you had before in place. Later updates
  skip the one you went back from, until there is a newer one.

## Updates are blocked

Yore and its updates are signed with a key, and this computer takes only what is
signed with a key it knows. When the key is not known, was withdrawn or has
ended, nothing at all is updated, neither Yore nor anything else.

The package `yore-repository` brings the key. pacman cannot check that one
package while the key is wrong, so compare the key yourself:

1. Get the package from `https://yore.computer/packages/arch/` as you did when
   you installed Yore.
2. Look at its key, in Terminal:

   ```sh
   tar -xzOf yore-repository-*.pkg.tar.gz usr/share/pacman/keyrings/yore.gpg | gpg --show-keys
   ```

   Compare the fingerprint with the one in the instructions you installed Yore
   with. When they differ, or you do not have them any more, do not install it.
3. Install it: `sudo pacman -U yore-repository-*.pkg.tar.gz`
4. Press **Check Now** again.

To update everything else in the meantime, open `/etc/pacman.conf` as an
administrator and take out the lines from `# >>> yore-repository` to
`# <<< yore-repository`. Yore is then not updated until you put them back.

## An earlier update was interrupted

`pacman` locks its list of packages while it works. When it is cut off, by a
power failure for example, the lock stays. The end of `/var/log/pacman.log` says
how far it came. Take the lock away with the command that Software Update
shows, then update again.

## After an update

A new Yore is in use after **Restart Yore**. Some updates are in use only after
the computer restarts, and until then a device you plug in may not work.

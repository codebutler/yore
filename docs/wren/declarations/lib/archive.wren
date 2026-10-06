// import "lib/archive" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Opens archives: their files listed, and each one's bytes read on demand.
class Archive {
  // Opens an archive from its bytes (read them with `Files.readBlob`).
  static open(source as Bytes) as ArchiveReader
}

// An open archive (`Archive.open` made it): list its files, read them, close
// it.
class ArchiveReader {
  // Every file in the archive, folders implied by their paths.
  entries() as List(of ArchiveEntry)

  // The bytes of the file at `path` (its data fork, for a Mac file).
  read(path as String) as Bytes

  // The resource fork of the Mac file at `path`, or null when it has none.
  resourceFork(path as String) as Bytes or Null

  // Whether any of the archive's contents are encrypted (a password opens
  // them).
  isEncrypted() as Bool

  // Gives the password for an encrypted archive; its files are listed again.
  unlock(password as String)

  // Closes the archive; it cannot be read after.
  close()
}

// One file in an archive.
class ArchiveEntry {
  // Its name, without the folders above it.
  name as String

  // Its size in bytes, unpacked (both forks for a Mac file).
  size as Num

  // When it was last changed, in milliseconds since 1970 (0: unknown).
  mtime as Num

  // The folder it is in, inside the archive ("" at the top, "src/lib" below).
  dir as String

  // Its path inside the archive: `dir` and `name` together.
  path as String

  // Mac Finder information, for a StuffIt file that has it.
  mac as MacFileInfo or Null
}

// Classic Mac Finder information a StuffIt file carries.
class MacFileInfo {
  // The four-character file type ("TEXT", "APPL"; "" when unset).
  type as String

  // The four-character creator code ("" when unset).
  creator as String

  // The Finder flags.
  finderFlags as Num

  // The resource fork's size in bytes (0: none).
  rsrcLen as Num
}

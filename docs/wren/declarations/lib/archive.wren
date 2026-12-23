// import "lib/archive" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ArchiveExtractOptions {
  paths as List(of String) or Null
}

// Opens archives: lists their files, reads each one on demand, and extracts
// them to folders.
class Archive {
  // Opens an archive from its bytes.
  static open(source as Bytes) as ArchiveReader

  // Opens the archive file at `path`.
  static openFile(path as String) as ArchiveReader
}

// An open archive (`Archive.openFile` made it): list its files, read and
// extract them, close it.
class ArchiveReader {
  // Every file in the archive, folders implied by their paths.
  entries() as List(of ArchiveEntry)

  // The bytes of the file at `path` (its data fork, for a Mac file).
  read(path as String) as Bytes

  // The resource fork of the Mac file at `path`, or null when it has none.
  resourceFork(path as String) as Bytes or Null

  // The icon the file at `path` carries, as a URL an Image shows, or null.
  icon(path as String) as String or Null

  // A URL of the file at `path`, for an Image or a player, good until the
  // archive closes.
  url(path as String) as String

  // Whether any of the archive's contents are encrypted (a password opens
  // them).
  isEncrypted() as Bool

  // Gives the password for an encrypted archive.
  unlock(password as String)

  // Extracts the archive, or some of it, into an existing folder.
  extract(folder as String) as ArchiveExtraction

  // Extracts the archive, or some of it, into an existing folder.
  extract(folder as String, options as ArchiveExtractOptions) as ArchiveExtraction

  // Extracts the archive, or some of it, into an existing folder.
  extract(folder as String, options as ArchiveExtractOptions, onProgress as Fn(ArchiveProgress)) as ArchiveExtraction

  // Extracts the whole archive into the folder the archive's file is in.
  extractBeside(archivePath as String) as ArchiveExtraction

  // Extracts the whole archive into the folder the archive's file is in.
  extractBeside(archivePath as String, onProgress as Fn(ArchiveProgress)) as ArchiveExtraction

  // Stops a running extraction; it answers with `cancelled` true, and files
  // already written stay.
  cancel()

  // Closes the archive: it cannot be read after, and its URLs stop working.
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

  // The pixel icon for its kind of file ("image", "file-text", "file").
  glyph as String

  // Its kind of file, for people ("PNG File", or "Application" from a Mac
  // file's type).
  typeName as String

  // Mac Finder information, for a StuffIt file that has it.
  mac as MacFileInfo or Null
}

// How far an extraction is.
class ArchiveProgress {
  // The files done, those that failed included.
  done as Num

  // The files to extract.
  total as Num

  // The last file done: its path inside the archive.
  path as String
}

// What an extraction did.
class ArchiveExtraction {
  // The folder the files were put in.
  folder as String

  // How many files were written.
  extracted as Num

  // How many could not be read or written (the console says why).
  failed as Num

  // Whether it was stopped before the last file.
  cancelled as Bool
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

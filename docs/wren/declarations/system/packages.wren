// import "system/packages" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record PackageListOptions {
  offline as Bool or Null
}

record RemovePackageOptions {
  confirm as Bool or Null
}

// Packages: the heavy content apps fetch on demand — encyclopedias, maps,
// guest systems, language models.
class Packages {
  // Every package the desktop offers, with what is installed (a channel
  // package's live version when online).
  static packages() as List(of PackageInfo)

  // Every package the desktop offers, with what is installed (a channel
  // package's live version when online).
  static packages(options as PackageListOptions) as List(of PackageInfo)

  // Installs or updates the package `id` through the Setup wizard; false when
  // the user cancels it.
  static install(id as String) as Bool

  // Removes the package `id` (its disc to the Trash, or its cached files);
  // false when it stays or was not installed.
  static remove(id as String) as Bool

  // Removes the package `id` (its disc to the Trash, or its cached files);
  // false when it stays or was not installed.
  static remove(id as String, options as RemovePackageOptions) as Bool

  // Makes sure the disc `id` is installed and mounted (the Setup wizard runs
  // only when it must fetch); answers its `/Discs` path.
  static ensureDisc(id as String) as String

  // Makes sure the package `id` of either kind is installed; answers a disc's
  // `/Discs` path, or null for cached files.
  static ensurePackage(id as String) as String or Null

  // Makes sure every package the app `appId` declares is installed (a
  // checklist when it has optional ones); answers each disc's path by package
  // id.
  static ensureApp(appId as String) as Map(of String, String)
}

// A package the desktop offers, and whether it is installed.
class PackageInfo {
  // Its id (what `install`, `remove` and `ensureDisc` take).
  id as String

  // Its name.
  title as String

  // Its glyph (a `px-` icon name).
  icon as String

  // "disc" (a mounted image), "files" (cached files) or "remote-image" (a
  // system image read in place from its host, cached as it is read).
  kind as String

  // How much it downloads, in bytes (0 when unknown).
  bytes as Num

  // The version the catalog offers.
  version as String

  // "missing", "current", "stale" (an update is available), "partial" (some
  // of a remote image is cached here, not all of it) or "unavailable" (this
  // desktop cannot install it; `unavailableReason` says why).
  state as String

  // Why an "unavailable" package cannot be installed here, else null.
  unavailableReason as String or Null

  // Whether it is published. False when there is nothing to install: a
  // channel package whose host answered that it has no latest.json, with no
  // disc installed here and an empty registry seed (the "not yet published"
  // row). Null when that is not known: the host could not be reached and no
  // disc is installed. True otherwise (always true once installed).
  published as Bool or Null

  // The version installed, or null when none is.
  installedVersion as String or Null

  // The app that uses it (an app id), or null.
  owner as String or Null

  // That app's name ("—" when none).
  ownerTitle as String

  // Whether that app is running now (removing the package shuts it down
  // first).
  running as Bool

  // Package-specific consequences to show before removal, when provided.
  removalNote as String or Null
}

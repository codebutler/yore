// Refresh the reference for emoji.html on the target Mac, from the repo root:
// curl -fsSL https://www.unicode.org/Public/emoji/latest/emoji-test.txt -o /tmp/emoji-test.txt
// swift scripts/build-macos-emoji.swift < /tmp/emoji-test.txt
// Names and groupings from Unicode emoji-test.txt, see data/UNICODE-LICENSE.txt.
import CoreText
import Foundation

let font = CTFontCreateWithName("AppleColorEmoji" as CFString, 32, nil)
let attributes = [NSAttributedString.Key(kCTFontAttributeName as String): font]

func supported(_ emoji: String) -> Bool {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: emoji, attributes: attributes))
    let runs = CTLineGetGlyphRuns(line) as! [CTRun]
    guard runs.count == 1, let run = runs.first else { return false }
    let actual = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
    guard CTFontCopyPostScriptName(actual) as String == "AppleColorEmoji" else { return false }

    var glyphs = [CGGlyph](repeating: 0, count: CTRunGetGlyphCount(run))
    CTRunGetGlyphs(run, CFRange(), &glyphs)
    if glyphs.count == 1 { return glyphs[0] != 0 }
    // Core Text assembles mixed-tone couples from two matching half glyphs.
    // Separate, ordinary glyphs would mean the sequence didn't compose.
    guard glyphs.count == 2,
          let left = CTFontCopyNameForGlyph(actual, glyphs[0]),
          let right = CTFontCopyNameForGlyph(actual, glyphs[1]) else { return false }
    let rhs = right as String
    return (left as String).hasSuffix(".L") && (rhs.hasSuffix(".R") || rhs.hasSuffix(".RA"))
}

var version = ""
var groups: [String] = []
var rows: [[String]] = []
var tested = 0
var unsupported: [String] = []
while let line = readLine() {
    if line.hasPrefix("# Version: ") { version = String(line.dropFirst(11)) }
    if line.hasPrefix("# group: ") {
        groups.append(String(line.dropFirst(9)))
        rows.append([])
    }
    if line.hasPrefix("#") || line.isEmpty { continue }
    // A standalone skin tone combines with the preceding space in a Swift Character.
    let parts = line.utf8.split(separator: 0x23, maxSplits: 1).map { String(decoding: $0, as: UTF8.self) }
    let status = parts[0].split(separator: ";").last!.trimmingCharacters(in: .whitespaces)
    guard status == "fully-qualified" || status == "component" else { continue }
    tested += 1
    let fields = parts[1].utf8.split(separator: 0x20, maxSplits: 2).map { String(decoding: $0, as: UTF8.self) }
    let emoji = fields[0]
    if !supported(emoji) {
        unsupported.append(emoji)
    }
    let pair = try JSONEncoder().encode([emoji, fields[2]])
    rows[rows.count - 1].append(String(decoding: pair, as: UTF8.self))
}
precondition(!version.isEmpty && groups.count == 10 && rows.allSatisfy { !$0.isEmpty })
let os = ProcessInfo.processInfo.operatingSystemVersion
let fontVersion = CTFontCopyName(font, kCTFontVersionNameKey)! as String
let sections = zip(groups, rows).map { group, entries in
    "    \"\(group)\": [\n      " + entries.joined(separator: ",\n      ") + "\n    ]"
}
let output = """
{
  "macOS": "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)",
  "fontVersion": "\(fontVersion)",
  "unicode": "\(version)",
  "tested": \(tested),
  "unsupported": \(String(decoding: try JSONEncoder().encode(unsupported), as: UTF8.self)),
  "groups": {
\(sections.joined(separator: ",\n"))
  }
}

"""
try output.write(toFile: "data/macos-emoji.json", atomically: true, encoding: .utf8)
print("Apple Color Emoji supports \(tested - unsupported.count) of \(tested) entries")

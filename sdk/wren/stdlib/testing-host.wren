// The runner's handle on the suites a test file registered. The runner
// interprets these as library lines (module "main"), so the class lives in
// the bootstrap, not in the testie module a test file imports. Each call is
// its own interpret: an abort ends only that test.
class TestieHost_ {
  static suites_ {
    if (__suites == null) __suites = []
    return __suites
  }
  static register_(suite) { suites_.add(suite) }
  static run_(s, t) { suites_[s].runOne_(t) }
  // The failure as arguments, for a caller that writes them as Wren literals.
  static failed_(s, t, message, line) { suites_[s].failed_(t, message, line) }
  // The failure read from the host ("testing.failure" answers
  // {"message": String, "line": Num or null}), so no message text is ever
  // spliced into Wren source (a `%(` in it would be interpolation).
  static failed_(s, t) {
    var failure = JSON_.parse(Host.call("testing.failure", ""))
    suites_[s].failed_(t, failure["message"], failure["line"])
  }
  static finish_(s) { suites_[s].finish_() }
}

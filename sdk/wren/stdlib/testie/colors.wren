// wren-testie/vendor/colors — ANSI escape constants, as upstream testie's
// vendored copy (vendor/colors.wren at ea0bc9b) declares them. Yore has no
// terminal, so the testie module runs Expect `withoutColors`; these stay for
// programs that import them by name.
class Colors {
  static BLACK { "\u001b[30m" }
  static RED { "\u001b[31m" }
  static GREEN { "\u001b[32m" }
  static YELLOW { "\u001b[33m" }
  static BLUE { "\u001b[34m" }
  static MAGENTA { "\u001b[35m" }
  static CYAN { "\u001b[36m" }
  static WHITE { "\u001b[37m" }
  static BLACK_B { "\u001b[40m" }
  static RED_B { "\u001b[41m" }
  static GREEN_B { "\u001b[42m" }
  static YELLOW_B { "\u001b[43m" }
  static BLUE_B { "\u001b[44m" }
  static MAGENTA_B { "\u001b[45m" }
  static CYAN_B { "\u001b[46m" }
  static WHITE_B { "\u001b[47m" }
  static RESET { "\u001b[0m" }
  static BOLD { "\u001b[1m" }
  static UNDERLINED { "\u001b[4m" }
  static BLINK { "\u001b[5m" }
  static REVERSED { "\u001b[7m" }
  static INVISIBLE { "\u001b[8m" }
}

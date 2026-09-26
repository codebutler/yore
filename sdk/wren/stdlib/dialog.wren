// Modal dialogs — wraps js/dialog.js. Each call suspends the Wren fiber
// (ASYNCIFY-backed) until the user dismisses the dialog, so a script can
// branch on user input without a callback hand-off.
//
//   Dialog.alert("Done.")
//   if (Dialog.confirm("Delete?")) { ... }
//   var name = Dialog.prompt("Your name?", "Anon")

class Dialog {
  static alert(message) {
    Ensure.string(message, "message")
    return Host.callJSON("dialog.alert", {"message": message})
  }

  static alert(message, title) {
    Ensure.string(message, "message")
    Ensure.string(title, "title")
    return Host.callJSON("dialog.alert", {"message": message, "title": title})
  }

  static confirm(message) {
    Ensure.string(message, "message")
    return Host.callJSON("dialog.confirm", {"message": message})
  }

  static prompt(message) {
    Ensure.string(message, "message")
    return Host.callJSON("dialog.prompt", {"message": message})
  }

  static prompt(message, defaultValue) {
    Ensure.string(message, "message")
    Ensure.string(defaultValue, "defaultValue")
    return Host.callJSON("dialog.prompt", {"message": message, "default": defaultValue})
  }
}

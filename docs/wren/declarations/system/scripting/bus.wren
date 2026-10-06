// import "system/scripting/bus" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Listens for desktop events (a window opened, a file added) and sends events
// of your own to other scripts.
class Bus {
  // Calls handler with each event's payload on topic, until cancelled.
  static on(topic as String, handler as Fn(Any)) as Subscription

  // Calls handler with the topic and payload of every event on the public
  // topics, until cancelled.
  static onAny(handler as Fn(String, Any)) as Subscription

  // Sends payload to every listener on topic (other scripts included).
  static emit(topic as String)

  // Sends payload to every listener on topic (other scripts included).
  static emit(topic as String, payload as Any)

  // The desktop's public topics, the ones onAny listens to.
  static publicTopics() as List(of String)
}

// A subscription `Bus.on` or `Bus.onAny` made: cancel it to stop listening.
class Subscription {
  // Whether it still delivers events.
  active as Bool // read-only

  // Stops it for good.
  cancel()
}

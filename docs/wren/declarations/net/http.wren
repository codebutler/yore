// import "net/http" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record FetchOptions {
  body as String or Null
  method as String or Null
  headers as Map(of String, String) or Null
}

record RequestOptions {
  method as String or Null
  headers as Map(of String, String) or Null
}

// Fetches from the web: files the desktop serves, and any site that allows
// it.
class Http {
  // Requests `url` and returns the reply once its headers arrive.
  static fetch(url as String) as HttpResponse

  // Requests `url` and returns the reply once its headers arrive.
  static fetch(url as String, options as FetchOptions) as HttpResponse

  // Sends `body` (bytes) to `url` and returns the reply: a POST unless
  // `options` names another method.
  static upload(url as String, body as Bytes) as HttpResponse

  // Sends `body` (bytes) to `url` and returns the reply: a POST unless
  // `options` names another method.
  static upload(url as String, body as Bytes, options as RequestOptions) as HttpResponse
}

// A server's reply: its status and headers, and a body read once as text,
// JSON or bytes.
class HttpResponse {
  // The status code: 200 for success, 404 for not found, and so on.
  status as Num // read-only

  // The status code's words ("OK", "Not Found"; "" when the server sent
  // none).
  statusText as String // read-only

  // Whether the status is a success (200 to 299).
  ok as Bool // read-only

  // The address the reply came from, after any redirects.
  url as String // read-only

  // Whether the request was redirected on its way.
  redirected as Bool // read-only

  // A header's value, by name in any case, or null when the reply has none.
  header(name as String) as String or Null

  // The names of the headers the reply shows, in lower case and sorted.
  headerNames() as List(of String)

  // The body as text (UTF-8).
  text() as String

  // The body parsed as JSON: a Map, List, String, Num, Bool or null.
  json() as Any

  // The body's raw bytes (an image, an archive).
  bytes() as Bytes
}

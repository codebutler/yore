# MethodMirror

Describes a single method discovered via [ClassMirror](help://ref:std/mirror:ClassMirror):
its signature, base name, arity, whether it is static or foreign, and source
location for Wren-defined methods.

### owner

The [ClassMirror](help://ref:std/mirror:ClassMirror) this method was queried from.

### signature

The canonical Wren signature, such as `"add(_)"`, `"count"`, or `"[_]=(_)"`.

### name

The method name without parameter placeholders, such as `"add"`, `"count"`,
`"value="`, or `"[]"`.

### arity

The number of arguments the method takes.

### isStatic

Whether the method is a static method or constructor on the class.

### isForeign

Whether the method is implemented in C (primitive or foreign) rather than Wren
bytecode.

### module

The module name where a Wren-defined method was compiled, or `null` for foreign
or primitive methods.

### line

The starting 1-based source line of a Wren-defined method, or `null` for foreign
or primitive methods.

### toString

Returns `"MethodMirror(<owner>.<signature>)"` (with `"static "` for static
methods).

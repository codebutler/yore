# ObjectMirror

A mirror inspecting a Wren value or class instance: its class, live instance
fields, and method lookup. Obtain one with `Mirror.reflect(value)` or
`ObjectMirror.new(value)`.

```wren
import "std/mirror" for Mirror

class Box {
  construct new(v) { _value = v }
}

var m = Mirror.reflect(Box.new(99))
System.print(m.className) //> Box
System.print(m.getField("_value")) //> 99
```

### ObjectMirror.new(target)

Creates an [ObjectMirror](help://ref:std/mirror:ObjectMirror) wrapping `target`.

### reflectee

The reflected object itself.

### classMirror

A [ClassMirror](help://ref:std/mirror:ClassMirror) for `reflectee.type`.

### className

The name of the object's class (`reflectee.type.name`).

### fields

A [Map](help://wren:core:Map) from instance field names (such as `"_x"`) to
their current values. Empty for values without Wren instance fields.

### hasField(name)

Whether the reflected instance has a field named `name`.

### getField(name)

Returns the current value of instance field `name`. Aborts if the instance has
no field with that name.

### respondsTo(signature)

Whether the reflected object's class implements `signature`.

### toString

Returns `"ObjectMirror(<className>)"`.

# Mirror

`Mirror` provides runtime reflection over classes, methods, instances, fibers,
and loaded modules. Import it from `"std/mirror"`.

```wren
import "std/mirror" for Mirror

class Point {
  construct new(x, y) {
    _x = x
    _y = y
  }
  x { _x }
}

var cm = Mirror.reflect(Point)
System.print(cm.name) //> Point
System.print(cm.hasMethod("x")) //> true
```

### Mirror.reflect(target)

Returns a [ClassMirror](help://ref:std/mirror:ClassMirror) when `target` is a
[Class](help://wren:core:Class), a [FiberMirror](help://ref:std/mirror:FiberMirror)
when `target` is a [Fiber](help://wren:core:Fiber), or an
[ObjectMirror](help://ref:std/mirror:ObjectMirror) for any other value.

```wren
import "std/mirror" for Mirror
System.print(Mirror.reflect(String)) //> ClassMirror(String)
System.print(Mirror.reflect("hi")) //> ObjectMirror(String)
```

### Mirror.reflectClass(cls)

Returns a [ClassMirror](help://ref:std/mirror:ClassMirror) for `cls`. Aborts if
`cls` is not a [Class](help://wren:core:Class).

```wren
import "std/mirror" for Mirror
System.print(Mirror.reflectClass(List).name) //> List
```

### Mirror.reflectObject(object)

Returns an [ObjectMirror](help://ref:std/mirror:ObjectMirror) wrapping `object`.

```wren
import "std/mirror" for Mirror
System.print(Mirror.reflectObject(42).className) //> Num
```

### Mirror.reflectFiber(fiber)

Returns a [FiberMirror](help://ref:std/mirror:FiberMirror) for `fiber`. Aborts if
`fiber` is not a [Fiber](help://wren:core:Fiber).

```wren
import "std/mirror" for Mirror
var f = Fiber.new { Fiber.yield() }
f.call()
System.print(Mirror.reflectFiber(f).state) //> other
```

### Mirror.moduleVariables(name)

Returns a [Map](help://wren:core:Map) of top-level variable names to values in
loaded module `name`, or `null` if no module by that name is loaded.

```wren
import "std/mirror" for Mirror
var vars = Mirror.moduleVariables("std/mirror")
System.print(vars.containsKey("Mirror")) //> true
System.print(Mirror.moduleVariables("no/such/module")) //> null
```

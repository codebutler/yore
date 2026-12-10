# ClassMirror

A mirror inspecting a Wren [Class](help://wren:core:Class): its supertype chain,
methods, fields, attributes, and foreign status. Obtain one with
`Mirror.reflect(cls)` or `ClassMirror.new(cls)`.

```wren
import "std/mirror" for ClassMirror
var cm = ClassMirror.new(List)
System.print(cm.name) //> List
System.print(cm.isSubclassOf(Sequence)) //> true
```

### ClassMirror.new(cls)

Creates a mirror for `cls`. Aborts if `cls` is not a [Class](help://wren:core:Class).

### reflectee

The reflected [Class](help://wren:core:Class) itself.

### name

The class's name as a [String](help://wren:core:String).

### attributes

The class's attributes (`cls.attributes`).

### supertype

A [ClassMirror](help://ref:std/mirror:ClassMirror) for the direct superclass, or
`null` for `Object`.

### supertypes

A [List](help://wren:core:List) of [ClassMirror](help://ref:std/mirror:ClassMirror)
objects walking up the superclass chain from the direct superclass to `Object`.

### methods

All instance methods defined on or inherited by the class, sorted by signature,
as a [List](help://wren:core:List) of [MethodMirror](help://ref:std/mirror:MethodMirror).

### ownMethods

Instance methods declared or overridden directly on this class, sorted by
signature, as a [List](help://wren:core:List) of
[MethodMirror](help://ref:std/mirror:MethodMirror).

### staticMethods

All static methods on the class's metaclass, sorted by signature, as a
[List](help://wren:core:List) of [MethodMirror](help://ref:std/mirror:MethodMirror).

### ownStaticMethods

Static methods declared directly on this class, sorted by signature, as a
[List](help://wren:core:List) of [MethodMirror](help://ref:std/mirror:MethodMirror).

### method(signature)

Returns the [MethodMirror](help://ref:std/mirror:MethodMirror) for instance method
`signature`, or `null` if the class does not implement it.

### staticMethod(signature)

Returns the [MethodMirror](help://ref:std/mirror:MethodMirror) for static method
`signature`, or `null` if the class does not implement it.

### hasMethod(signature)

Whether instances of this class implement `signature`.

### hasStaticMethod(signature)

Whether this class implements static method `signature`.

### fieldNames

All instance field names in declaration order (inherited fields first), as a
[List](help://wren:core:List) of [String](help://wren:core:String).

### ownFieldNames

Instance field names declared directly by this class, as a
[List](help://wren:core:List) of [String](help://wren:core:String).

### fieldCount

Total number of instance fields (including inherited fields); `0` for foreign
and built-in classes without Wren fields.

### isForeign

Whether instances of this class are foreign objects.

### isSubclassOf(other)

Whether this class is `other` or inherits from `other`. Accepts either a
[Class](help://wren:core:Class) or a [ClassMirror](help://ref:std/mirror:ClassMirror).

### toString

Returns `"ClassMirror(<name>)"`.

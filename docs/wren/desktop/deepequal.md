# DeepEqual

Compares values by their contents: two lists are equal when they have equal
items in the same order, two maps when they have the same keys with equal
values, at any depth; anything else is compared with `==`.
[Expect](help://ref:wren-testie/testie:Expect)'s `toEqual` uses it for lists and maps.

```wren
import "wren-testie/src/expect" for DeepEqual
System.print(DeepEqual.isEqual([1, {"a": 2}], [1, {"a": 2}])) //> true
System.print(DeepEqual.isEqual([1, 2], [2, 1])) //> false
```

### DeepEqual.isEqual(a, b)

Whether `a` and `b` are equal by their contents.

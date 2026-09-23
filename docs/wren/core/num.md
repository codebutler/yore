# Num

Every number in Wren is a `Num`: a 64-bit floating-point value (an IEEE 754
double). There is no separate integer type — `3` and `3.0` are the same
number, and integers are exact up to `Num.maxSafeInteger`. Number literals
can be decimal (`1.5`, `1e3`) or hexadecimal (`0xff`). See
[values](help://wren:guide:values).

Numbers print with up to 14 significant digits; whole numbers print without a
decimal point, and very large or small ones in exponent form.

```wren
System.print(1.0)           //> 1
System.print(10 / 4)        //> 2.5
System.print(0.1 + 0.2)     //> 0.3
System.print(1e21)          //> 1e+21
System.print(1 / 3)         //> 0.33333333333333
```

Arithmetic never converts types: an operator whose right operand is not a
number aborts the fiber.

### Num.fromString(value)

Parses the string `value` as a number literal and returns it, or `null` if it
is not one. Leading and trailing whitespace is allowed; any other extra
character makes it fail. Decimal, exponent and hexadecimal forms all parse.

```wren
System.print(Num.fromString("42"))      //> 42
System.print(Num.fromString(" 1.5 "))   //> 1.5
System.print(Num.fromString("1e3"))     //> 1000
System.print(Num.fromString("0xff"))    //> 255
System.print(Num.fromString("12abc"))   //> null
System.print(Num.fromString(""))        //> null
```

Aborts the fiber if `value` is not a string, or if the number is too large to
represent (`"1e999"`).

### Num.infinity

Positive infinity. It prints as `infinity`; negate it for `-infinity`.
Dividing a non-zero number by zero also produces an infinity.

```wren
System.print(Num.infinity)   //> infinity
System.print(-1 / 0)         //> -infinity
```

### Num.nan

A NaN ("not a number") value. It prints as `nan`. NaN is not equal to
anything, itself included — test for it with `isNan`.

```wren
System.print(Num.nan)                //> nan
System.print(Num.nan == Num.nan)     //> false
System.print((0 / 0).isNan)          //> true
```

### Num.pi

The value of π, the ratio of a circle's circumference to its diameter.

```wren
System.print(Num.pi)  //> 3.1415926535898
```

### Num.tau

The value of τ, which is `2 * Num.pi` — a full turn in radians.

### Num.largest

The largest finite number Wren can represent, about `1.8e+308`. Anything
bigger is `infinity`.

### Num.smallest

The smallest positive normalized number Wren can represent, about
`2.2e-308`.

### Num.maxSafeInteger

The largest integer Wren can represent exactly: `9007199254740991`
(2^53 − 1). Above it, not every integer has its own value, so
arithmetic on integers stops being exact.

```wren
var max = Num.maxSafeInteger
System.print(max + 1 == max + 2)  //> true
```

### Num.minSafeInteger

The smallest integer Wren can represent exactly: `-9007199254740991`.

### -(other)

Subtracts `other` from this number. Aborts the fiber if `other` is not a
number.

### +(other)

Adds `other` to this number. Aborts the fiber if `other` is not a number —
Wren does not turn `1 + "1"` into a string; use interpolation (`"%(1)1"`)
instead.

```wren error
System.print(1 + "1") //! Right operand must be a number.
```

### *(other)

Multiplies this number by `other`. Aborts the fiber if `other` is not a
number.

### /(other)

Divides this number by `other`. This is floating-point division, so the
result can have a fraction; dividing by zero gives `infinity`, `-infinity`,
or `nan` (for `0 / 0`) rather than an error. Aborts the fiber if `other` is
not a number.

```wren
System.print(7 / 2)          //> 3.5
System.print((7 / 2).floor)  //> 3
System.print(1 / 0)          //> infinity
```

### <(other)

Returns `true` if this number is less than `other`. Aborts the fiber if
`other` is not a number.

### >(other)

Returns `true` if this number is greater than `other`. Aborts the fiber if
`other` is not a number.

### <=(other)

Returns `true` if this number is less than or equal to `other`. Aborts the
fiber if `other` is not a number.

### >=(other)

Returns `true` if this number is greater than or equal to `other`. Aborts
the fiber if `other` is not a number.

### &(other)

Bitwise AND. Both numbers are first converted to 32-bit unsigned integers;
each bit of the result is set only where it is set in both.

Every bitwise operator converts its numbers the same way: any fraction is
dropped, then the result wraps modulo 2^32. A negative number becomes its
two's complement, so `-1` is `0xffffffff`, and `0x100000005` becomes `5`.
`nan` and the infinities become `0`. This is the conversion JavaScript's
bitwise operators use. Aborts the fiber if `other` is not a number.

```wren
System.print(12 & 10)            //> 8
System.print(0xff & 15)          //> 15
System.print(-1 & 255)           //> 255
System.print(-256 & 0xffff)      //> 65280
System.print(0x100000005 & 0xff) //> 5
```

### |(other)

Bitwise OR. Both numbers are converted to 32-bit unsigned integers (as for
`&`); each bit of the result is set where it is set in either. Aborts the
fiber if `other` is not a number.

```wren
System.print(12 | 3)   //> 15
System.print(5.7 | 0)  //> 5
```

### ^(other)

Bitwise exclusive OR. Both numbers are converted to 32-bit unsigned integers
(as for `&`); each bit of the result is set where it is set in exactly one of
them. Aborts the fiber if `other` is not a number.

```wren
System.print(0xff ^ 0x0f)  //> 240
```

### <<(other)

Shifts this number's bits left by `other` places, after converting both to
32-bit unsigned integers (as for `&`). Bits shifted past bit 31 are lost.
Only the low five bits of the shift distance count, so `1 << 32` is `1` and
`1 << 33` is `2`, as in JavaScript. Aborts the fiber if `other` is not a
number.

```wren
System.print(1 << 4)   //> 16
System.print(1 << 31)  //> 2147483648
System.print(1 << 32)  //> 1
System.print(-1 << 4)  //> 4294967280
```

### >>(other)

Shifts this number's bits right by `other` places, after converting both to
32-bit unsigned integers (as for `&`). Zeros shift in from the left, even
for a negative number, and only the low five bits of the distance count (as
for `<<`). Aborts the fiber if `other` is not a number.

```wren
System.print(256 >> 4)  //> 16
System.print(-1 >> 28)  //> 15
```

### abs

The absolute value of the number.

```wren
System.print((-123).abs)  //> 123
```

### acos

The arc cosine of the number, in radians.

### asin

The arc sine of the number, in radians.

### atan

The arc tangent of the number, in radians.

```wren
System.print(1.atan * 4 == Num.pi)  //> true
```

### cbrt

The cube root of the number. Unlike `pow(1 / 3)`, it works for negative
numbers.

```wren
System.print(27.cbrt)     //> 3
System.print((-8).cbrt)   //> -2
```

### ceil

Rounds the number up, toward positive infinity, to the nearest integer.

```wren
System.print(1.5.ceil)     //> 2
System.print((-3.2).ceil)  //> -3
```

### cos

The cosine of the number, which is an angle in radians.

### floor

Rounds the number down, toward negative infinity, to the nearest integer.

```wren
System.print(1.5.floor)     //> 1
System.print((-3.2).floor)  //> -4
```

### -

Negates the number.

```wren
var a = 123
System.print(-a)  //> -123
```

### round

Rounds the number to the nearest integer. Halves round away from zero.

```wren
System.print(1.5.round)     //> 2
System.print((-3.2).round)  //> -3
System.print((-3.7).round)  //> -4
System.print((-2.5).round)  //> -3
```

### min(other)

Returns the smaller of this number and `other`. Aborts the fiber if `other`
is not a number.

```wren
System.print(3.min(7))  //> 3
```

### max(other)

Returns the larger of this number and `other`. Aborts the fiber if `other`
is not a number.

```wren
System.print(3.max(7))  //> 7
```

### clamp(min, max)

Returns this number limited to the range `min` to `max`: `min` if it is
smaller, `max` if it is larger, otherwise the number itself. Aborts the fiber
if `min` or `max` is not a number.

```wren
System.print(12.clamp(0, 10))  //> 10
System.print((-4).clamp(0, 10))  //> 0
System.print(5.clamp(0, 10))   //> 5
```

### sin

The sine of the number, which is an angle in radians.

```wren
System.print((Num.pi / 2).sin)  //> 1
```

### sqrt

The square root of the number, or `nan` if the number is negative.

```wren
System.print(9.sqrt)          //> 3
System.print((-1).sqrt.isNan) //> true
```

### tan

The tangent of the number, which is an angle in radians.

### log

The natural (base *e*) logarithm of the number. Returns `nan` for a negative
number and `-infinity` for `0`.

### log2

The base-2 logarithm of the number. Returns `nan` for a negative number.

```wren
System.print(1024.log2)  //> 10
```

### exp

*e* (Euler's number, about 2.718) raised to the power of this number.

```wren
System.print(1.exp)      //> 2.718281828459
System.print(3.exp.log)  //> 3
```

### %(denominator)

The remainder of dividing this number by `denominator` (also called mod or
modulus). It works on fractions too, and the result has the same sign as this
number, not the denominator. Aborts the fiber if `denominator` is not a
number.

```wren
System.print(5 % 3)     //> 2
System.print(-5 % 3)    //> -2
System.print(5.5 % 2)   //> 1.5
```

### ~

Bitwise NOT. The number is converted to a 32-bit unsigned integer (as for
`&`) and every bit is flipped.

```wren
System.print(~0)     //> 4294967295
System.print(~5)     //> 4294967290
System.print(~(-1))  //> 0
```

### ..(to)

Creates an inclusive [Range](help://wren:core:Range) from this number to
`to`. Aborts the fiber if `to` is not a number.

```wren
var range = 1.2..3.4
System.print(range.min)          //> 1.2
System.print(range.max)          //> 3.4
System.print(range.isInclusive)  //> true
System.print((1..3).toList)      //> [1, 2, 3]
```

### ...(to)

Creates a [Range](help://wren:core:Range) from this number up to, but not
including, `to`. Aborts the fiber if `to` is not a number.

```wren
System.print((1...3).toList)        //> [1, 2]
System.print((1...3).isInclusive)   //> false
```

### atan(x)

The arc tangent of this number divided by `x`, in radians, using the signs of
both to pick the quadrant — like `atan2(y, x)` in other languages, with this
number as `y`. Aborts the fiber if `x` is not a number.

```wren
System.print(1.atan(1) == Num.pi / 4)  //> true
```

### pow(power)

Raises this number to `power`. Returns `nan` when the number is negative and
`power` is not an integer. Aborts the fiber if `power` is not a number.

```wren
System.print(2.pow(10))      //> 1024
System.print((-2).pow(3))    //> -8
System.print(2.pow(0.5))     //> 1.4142135623731
```

### fraction

The fractional part of the number — the part after the decimal point. It has
the same sign as the number.

```wren
System.print(1.5.fraction)     //> 0.5
System.print((-3.2).fraction)  //> -0.2
```

### isInfinity

Whether the number is positive or negative infinity.

```wren
System.print(99999.isInfinity)   //> false
System.print((1 / 0).isInfinity) //> true
```

### isInteger

Whether the number is a whole number. Infinities and `nan` are not integers.

```wren
System.print(2.isInteger)    //> true
System.print(2.3.isInteger)  //> false
```

### isNan

Whether the number is [not a number](http://en.wikipedia.org/wiki/NaN). It
is `false` for ordinary numbers and infinities, and `true` for results like
`0 / 0` or the square root of a negative number. Use this rather than `==`,
because `nan` is not equal to itself.

### sign

The sign of the number: `-1` for a negative number, `1` for a positive one,
and `0` for zero.

```wren
System.print((-5).sign)  //> -1
System.print(0.sign)     //> 0
```

### toString

The number as a string, formatted the way `System.print` shows it.

```wren
System.print(3.toString + "!")  //> 3!
```

### truncate

Rounds the number toward zero to the nearest integer: the same as `floor` for
positive numbers and `ceil` for negative ones.

```wren
System.print(1.5.truncate)     //> 1
System.print((-3.2).truncate)  //> -3
```

### ==(other)

Returns `true` if `other` is a number with the same value. Comparing with a
value that is not a number returns `false` instead of aborting. `nan` is not
equal to any number, including itself.

```wren
System.print(1 == 1.0)   //> true
System.print(1 == "1")   //> false
```

### !=(other)

Returns `true` if `other` is not a number with the same value — the opposite
of `==`.

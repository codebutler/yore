# Random

A fast pseudo-random number generator (the WELL512a algorithm). Each
`Random` object produces its own stream of numbers from an internal state
set by a *seed*: two generators with the same seed produce exactly the same
numbers, which makes seeded runs repeatable. It is not suitable for
cryptography.

`Random` lives in the optional `random` module, so import it first:

```wren
import "random" for Random

var dice = Random.new()
var roll = dice.int(1, 7)
System.print(roll >= 1 && roll <= 6)  //> true
```

`random` and `meta` ([Meta](help://wren:core:Meta)) are the only modules a
script can import in pc; everything else — the core classes and the desktop
library — is available without an import. See
[modules](help://wren:guide:modules).

### Random.new()

Creates a generator seeded from the current time, so each run gives
different numbers.

### Random.new(seed)

Creates a generator seeded with `seed`, which is either a number or a
non-empty [Sequence](help://wren:core:Sequence) of numbers. A sequence
supplies up to sixteen seed values; if it has fewer, they are repeated to
fill sixteen, and elements after the sixteenth are ignored.

```wren
import "random" for Random

var a = Random.new(42)
var b = Random.new(42)
System.print(a.int(1000) == b.int(1000))  //> true

var c = Random.new("appleseed".codePoints)
```

Aborts the fiber if `seed` is neither a number nor a sequence, or is an empty
sequence, or holds something other than numbers.

### float()

Returns a random number from `0` up to, but not including, `1`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.float())  //> 0.61170465614228
System.print(random.float())  //> 0.38134887891931
System.print(random.float())  //> 0.38981691687208
```

### float(end)

Returns a random number from `0` up to, but not including, `end`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.float(0))     //> 0
System.print(random.float(100))   //> 38.134887891931
System.print(random.float(-100))  //> -38.981691687208
```

### float(start, end)

Returns a random number from `start` up to, but not including, `end`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.float(3, 4))     //> 3.6117046561423
System.print(random.float(-10, 10))  //> -2.3730224216139
System.print(random.float(-4, 2))    //> -1.6610984987675
```

### int()

Returns a random integer from `0` up to, but not including, 2^32
(`4294967296`) — the generator's raw 32-bit output. Most code wants
`int(end)` or `int(start, end)` instead.

### int(end)

Returns a random integer from `0` up to, but not including, `end`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.int(1))    //> 0
System.print(random.int(10))   //> 3
System.print(random.int(-50))  //> -20
```

### int(start, end)

Returns a random integer from `start` up to, but not including, `end`. To
roll a six-sided die, use `int(1, 7)`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.int(3, 4))     //> 3
System.print(random.int(-10, 10))  //> -3
System.print(random.int(-4, 2))    //> -2
```

### sample(list)

Returns one element of `list`, chosen at random. Aborts the fiber if `list`
is empty.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.sample(["rock", "paper", "scissors"]))  //> paper
```

### sample(list, count)

Returns a new list of `count` different elements of `list`, chosen at
random — no position in `list` is picked twice. Aborts the fiber if `count`
is greater than the number of elements in `list`.

```wren
import "random" for Random

var random = Random.new(12345)
System.print(random.sample((1..10).toList, 3))  //> [5, 4, 10]
```

### shuffle(list)

Shuffles `list` in place into a random order (a Fisher-Yates shuffle, so
every order is equally likely), and returns `null`.

```wren
import "random" for Random

var random = Random.new(12345)
var list = (1..5).toList
random.shuffle(list)
System.print(list)  //> [4, 3, 1, 5, 2]
```

A long list has far more possible orders than the generator has internal
states — a 52-card deck has about 8 × 10^67 — so most orders of a
large list can never come up.

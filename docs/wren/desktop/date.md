# Date

A `Date` is one moment in local time, split into its parts. `Date.now()`
reads the clock; [Time.now](help://wren:desktop:Time) is the same moment as a
single number, which is what to store or subtract.

```wren
var now = Date.now()
System.print(now.year) //> 2023
System.print(now.month >= 1 && now.month <= 12) //> true
```

Read the clock once and use that one Date, so the parts always agree: two
calls to `Date.now()` a moment apart can straddle a second (or a midnight).

```wren
var now = Date.now()
var stamp = "%(now.hour):%(now.minute)"
```

### Date.now()

The local date and time now.

### Date.fromEpoch(ms)

The local date and time `ms` milliseconds after 1 January 1970 UTC, the
number [Time.now](help://wren:desktop:Time) returns.

```wren
var then = Date.fromEpoch(Time.now)
System.print(then.epoch == Time.now) //> true
```

### year

The year, like `2026`.

### month

The month, 1 (January) to 12.

### day

The day of the month, 1 to 31.

### weekday

The day of the week, 0 (Sunday) to 6 (Saturday).

### hour

The hour, 0 to 23.

### minute

The minute, 0 to 59.

### second

The second, 0 to 59.

### millisecond

The millisecond, 0 to 999.

### epoch

The same moment as milliseconds since 1 January 1970 UTC.

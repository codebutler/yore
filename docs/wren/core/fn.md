# Fn

A first-class function: an object that wraps a chunk of code so you can store
it, pass it around and call it later. You make one with a block — the
`{ … }` or `{|params| … }` you pass to methods like `each` and `map` — and
call it with `call`. See [functions](help://wren:guide:functions).

```wren
var add = Fn.new {|a, b| a + b }
System.print(add.call(2, 3))  //> 5
System.print(add.arity)       //> 2
System.print(add)             //> <fn>
```

A function whose body is a single expression on one line, like the `add`
above, returns that expression's value. A longer body returns what its
`return` statement gives, or `null` if it has none.

### Fn.new(function)

Returns `function`. A block is already a function, so this does nothing but
hand it back — it exists so you can write a bare function where Wren expects
an expression, instead of passing it as a block argument to some other
method.

```wren
var greet = Fn.new {|name|
  System.print("Hello, %(name)")
}
greet.call("Ada")  //> Hello, Ada
```

Aborts the fiber if `function` is not a function.

### arity

The number of parameters the function declares.

```wren
System.print(Fn.new {}.arity)             //> 0
System.print(Fn.new {|a, b, c| a }.arity) //> 3
```

### call(arguments...)

Calls the function with the given arguments, from none up to sixteen, and
returns what it returns.

```wren
var fn = Fn.new {|arg|
  System.print(arg)
}
fn.call("Hello world")  //> Hello world
```

Extra arguments beyond the function's arity are ignored. Too few aborts the
fiber:

```wren error
Fn.new {|a, b| a + b }.call(1) //! Function expects more arguments.
```

### toString

The string `<fn>`.

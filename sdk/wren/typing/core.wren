// The Wren core's types (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 3.4, slice T6). Declarations only: the language service reads this file
// for what the core's members take and give, and the VM never compiles it.
// The members themselves, their parameter names and their descriptions still
// come from the VM's own source and docs/wren/core; a head here only adds
// types to the member with the same signature. Every head names a member the
// VM has (sdk/wren/typing/core.test.ts), so this file cannot invent one.

class Object {
  ! as Bool
  ==(other as Any) as Bool
  !=(other as Any) as Bool
  is(type as Class) as Bool
  toString as String
  type as Class
  static same(a as Any, b as Any) as Bool
  static hash(obj as Any) as Num
}

class Class {
  name as String
  supertype as Class or Null
  admits(value as Any) as Bool
  toString as String
}

class Bool {
  toString as String
  ! as Bool
}

class Null {
  ! as Bool
  toString as String
}

class Num {
  static fromString(value as String) as Num or Null
  static infinity as Num
  static nan as Num
  static pi as Num
  static tau as Num
  static largest as Num
  static smallest as Num
  static maxSafeInteger as Num
  static minSafeInteger as Num
  -(other as Num) as Num
  +(other as Num) as Num
  *(other as Num) as Num
  /(other as Num) as Num
  %(other as Num) as Num
  <(other as Num) as Bool
  >(other as Num) as Bool
  <=(other as Num) as Bool
  >=(other as Num) as Bool
  &(other as Num) as Num
  |(other as Num) as Num
  ^(other as Num) as Num
  <<(other as Num) as Num
  >>(other as Num) as Num
  ..(to as Num) as Range
  ...(to as Num) as Range
  ==(other as Any) as Bool
  !=(other as Any) as Bool
  - as Num
  ~ as Num
  abs as Num
  acos as Num
  asin as Num
  atan as Num
  atan(x as Num) as Num
  cbrt as Num
  ceil as Num
  cos as Num
  exp as Num
  floor as Num
  fraction as Num
  log as Num
  log2 as Num
  pow(power as Num) as Num
  round as Num
  sign as Num
  sin as Num
  sqrt as Num
  tan as Num
  truncate as Num
  min(other as Num) as Num
  max(other as Num) as Num
  clamp(min as Num, max as Num) as Num
  isInfinity as Bool
  isInteger as Bool
  isNan as Bool
  toString as String
}

class Sequence(of T) {
  all(f as Fn(T) as Bool) as Bool
  any(f as Fn(T) as Bool) as Bool
  contains(element as Any) as Bool
  count as Num
  count(f as Fn(T) as Bool) as Num
  each(f as Fn(T)) as Null
  isEmpty as Bool
  map(of U)(transformation as Fn(T) as U) as Sequence(of U)
  skip(count as Num) as Sequence(of T)
  take(count as Num) as Sequence(of T)
  where(predicate as Fn(T) as Bool) as Sequence(of T)
  reduce(of U)(acc as U, f as Fn(U, T) as U) as U
  reduce(f as Fn(T, T) as T) as T
  join() as String
  join(sep as String) as String
  toList as List(of T)
}

class String is Sequence(of String) {
  static fromCodePoint(codePoint as Num) as String
  static fromByte(byte as Num) as String
  +(other as String) as String
  *(count as Num) as String
  [index as Num] as String
  contains(other as String) as Bool
  startsWith(prefix as String) as Bool
  endsWith(suffix as String) as Bool
  indexOf(search as String) as Num
  indexOf(search as String, start as Num) as Num
  split(delimiter as String) as List(of String)
  replace(from as String, to as String) as String
  trim() as String
  trim(chars as String) as String
  trimStart() as String
  trimStart(chars as String) as String
  trimEnd() as String
  trimEnd(chars as String) as String
  bytes as Sequence(of Num)
  codePoints as Sequence(of Num)
  toString as String
}

class List(of T) is Sequence(of T) {
  static filled(of E)(size as Num, element as E) as List(of E)
  [index as Num] as T
  [index as Num]=(value as T) as T
  add(item as T) as T
  addAll(other as Sequence(of T)) as Sequence(of T)
  insert(index as Num, item as T) as T
  remove(value as Any) as T or Null
  removeAt(index as Num) as T
  clear() as Null
  count as Num
  indexOf(value as Any) as Num
  swap(a as Num, b as Num) as Null
  sort() as List(of T)
  sort(comparer as Fn(T, T) as Bool) as List(of T)
  +(other as Sequence(of T)) as List(of T)
  *(count as Num) as List(of T)
  toString as String
}

class Map(of K, V) is Sequence(of MapEntry(of K, V)) {
  [key as K] as V or Null
  [key as K]=(value as V) as V
  clear() as Null
  containsKey(key as Any) as Bool
  count as Num
  remove(key as Any) as V or Null
  keys as Sequence(of K)
  values as Sequence(of V)
  toString as String
}

class MapEntry(of K, V) {
  static new(of A, B)(key as A, value as B) as MapEntry(of A, B)
  key as K
  value as V
  toString as String
}

class Range is Sequence(of Num) {
  from as Num
  to as Num
  min as Num
  max as Num
  isInclusive as Bool
  toString as String
}

class Fn {
  arity as Num
  toString as String
}

class Fiber {
  static new(fn as Fn) as Fiber
  static abort(message as Any) as Null
  static current as Fiber
  static suspend() as Any
  static yield() as Any
  static yield(value as Any) as Any
  call() as Any
  call(value as Any) as Any
  error as Any
  isDone as Bool
  transfer() as Any
  transfer(value as Any) as Any
  transferError(error as Any) as Any
  try() as Any
  try(value as Any) as Any
}

class System {
  static clock as Num
  static gc() as Null
  static print() as Null
  static print(obj as Any) as Any
  static printAll(sequence as Sequence) as Null
  static write(obj as Any) as Any
  static writeAll(sequence as Sequence) as Null
}

class Random {
  static new() as Random
  static new(seed as Num or Sequence(of Num)) as Random
  float() as Num
  float(end as Num) as Num
  float(start as Num, end as Num) as Num
  int() as Num
  int(end as Num) as Num
  int(start as Num, end as Num) as Num
  sample(of E)(list as List(of E)) as E
  sample(of E)(list as List(of E), count as Num) as List(of E)
  shuffle(list as List) as Null
}

class Meta {
  static getModuleVariables(module as String) as List(of String)
  static eval(source as String) as Null
  static compileExpression(source as String) as Fn or Null
  static compile(source as String) as Fn or Null
}

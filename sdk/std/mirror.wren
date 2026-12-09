// Runtime reflection over classes, methods, instances, fibers, and modules:
// `import "std/mirror" for Mirror, ClassMirror, ObjectMirror, FiberMirror, MethodMirror`.
//
// Backed by VM-internal C foreigns in vendor/wren/wren_host.c (bound only for
// `Mirror_` in this module), so reflection runs synchronously inside the VM
// with no host round-trips.

class Mirror_ {
  foreign static classMethods_(cls, isStatic, ownOnly)
  foreign static hasMethod_(cls, isStatic, signature)
  foreign static classFields_(cls, ownOnly)
  foreign static classFieldCount_(cls)
  foreign static classIsForeign_(cls)
  foreign static objectFields_(obj)
  foreign static fiberState_(fiber)
  foreign static fiberCaller_(fiber)
  foreign static fiberFrames_(fiber)
  foreign static moduleVariables_(name)
}

class Mirror {
  static reflect(target as Any) as Any {
    if (target is Class) return ClassMirror.new(target)
    if (target is Fiber) return FiberMirror.new(target)
    return ObjectMirror.new(target)
  }

  static reflectClass(cls as Class) as ClassMirror { ClassMirror.new(cls) }

  static reflectObject(object as Any) as ObjectMirror { ObjectMirror.new(object) }

  static reflectFiber(fiber as Fiber) as FiberMirror { FiberMirror.new(fiber) }

  static moduleVariables(name as String) as Map or Null {
    if (!(name is String)) Fiber.abort("Module name must be a String.")
    return Mirror_.moduleVariables_(name)
  }
}

class MethodMirror {
  construct new_(owner, signature, isStatic, isForeign, module, line) {
    _owner = owner
    _signature = signature
    _isStatic = isStatic
    _isForeign = isForeign
    _module = module
    _line = line
    _name = MethodMirror.parseName_(signature)
    _arity = MethodMirror.parseArity_(signature)
  }

  static parseName_(sig) {
    if (sig.startsWith("[")) {
      var eq = sig.indexOf("=")
      return eq >= 0 ? "[]=" : "[]"
    }
    var paren = sig.indexOf("(")
    return paren >= 0 ? sig[0...paren] : sig
  }

  static parseArity_(sig) {
    var count = 0
    var inside = false
    for (ch in sig) {
      if (ch == "(" || ch == "[") {
        inside = true
      } else if (ch == ")" || ch == "]") {
        inside = false
      } else if (inside && ch == "_") {
        count = count + 1
      }
    }
    return count
  }

  owner as ClassMirror { _owner }
  signature as String { _signature }
  name as String { _name }
  arity as Num { _arity }
  isStatic as Bool { _isStatic }
  isForeign as Bool { _isForeign }
  module as String or Null { _module }
  line as Num or Null { _line }

  toString as String {
    var prefix = _isStatic ? "static " : ""
    return "MethodMirror(%(prefix)%(_owner.name).%(_signature))"
  }
}

class ClassMirror {
  construct new(cls as Class) {
    if (!(cls is Class)) Fiber.abort("Expected a Class.")
    _cls = cls
  }

  reflectee as Class { _cls }
  name as String { _cls.name }
  attributes as Any { _cls.attributes }

  supertype as ClassMirror or Null {
    var sup = _cls.supertype
    return sup != null ? ClassMirror.new(sup) : null
  }

  supertypes as List(of ClassMirror) {
    var out = []
    var cur = _cls.supertype
    while (cur != null) {
      out.add(ClassMirror.new(cur))
      cur = cur.supertype
    }
    return out
  }

  static compareStrings_(a, b) {
    var ab = a.bytes
    var bb = b.bytes
    var n = ab.count < bb.count ? ab.count : bb.count
    for (i in 0...n) {
      if (ab[i] != bb[i]) return ab[i] < bb[i]
    }
    return ab.count < bb.count
  }

  wrapMethods_(raw, isStatic) {
    var list = raw.map {|entry|
      return MethodMirror.new_(this, entry[0], isStatic, entry[1], entry[2], entry[3])
    }.toList
    list.sort {|a, b| ClassMirror.compareStrings_(a.signature, b.signature) }
    return list
  }

  methods as List(of MethodMirror) {
    return wrapMethods_(Mirror_.classMethods_(_cls, false, false), false)
  }

  ownMethods as List(of MethodMirror) {
    return wrapMethods_(Mirror_.classMethods_(_cls, false, true), false)
  }

  staticMethods as List(of MethodMirror) {
    return wrapMethods_(Mirror_.classMethods_(_cls, true, false), true)
  }

  ownStaticMethods as List(of MethodMirror) {
    return wrapMethods_(Mirror_.classMethods_(_cls, true, true), true)
  }

  method(signature as String) as MethodMirror or Null {
    if (!(signature is String)) Fiber.abort("Method signature must be a String.")
    for (m in methods) {
      if (m.signature == signature) return m
    }
    return null
  }

  staticMethod(signature as String) as MethodMirror or Null {
    if (!(signature is String)) Fiber.abort("Method signature must be a String.")
    for (m in staticMethods) {
      if (m.signature == signature) return m
    }
    return null
  }

  hasMethod(signature as String) as Bool {
    if (!(signature is String)) Fiber.abort("Method signature must be a String.")
    return Mirror_.hasMethod_(_cls, false, signature)
  }

  hasStaticMethod(signature as String) as Bool {
    if (!(signature is String)) Fiber.abort("Method signature must be a String.")
    return Mirror_.hasMethod_(_cls, true, signature)
  }

  fieldNames as List(of String) { Mirror_.classFields_(_cls, false) }
  ownFieldNames as List(of String) { Mirror_.classFields_(_cls, true) }
  fieldCount as Num { Mirror_.classFieldCount_(_cls) }
  isForeign as Bool { Mirror_.classIsForeign_(_cls) }

  isSubclassOf(other as Any) as Bool {
    var target = other is ClassMirror ? other.reflectee : other
    if (!(target is Class)) Fiber.abort("Expected a Class or ClassMirror.")
    var cur = _cls
    while (cur != null) {
      if (Object.same(cur, target)) return true
      cur = cur.supertype
    }
    return false
  }

  toString as String { "ClassMirror(%(_cls.name))" }
}

class ObjectMirror {
  construct new(target as Any) {
    _target = target
  }

  reflectee as Any { _target }
  classMirror as ClassMirror { ClassMirror.new(_target.type) }
  className as String { _target.type.name }
  fields as Map { Mirror_.objectFields_(_target) }

  hasField(name as String) as Bool {
    if (!(name is String)) Fiber.abort("Field name must be a String.")
    return fields.containsKey(name)
  }

  getField(name as String) as Any {
    if (!(name is String)) Fiber.abort("Field name must be a String.")
    var map = fields
    if (!map.containsKey(name)) Fiber.abort("%(_target.type.name) has no field '%(name)'.")
    return map[name]
  }

  respondsTo(signature as String) as Bool { classMirror.hasMethod(signature) }

  toString as String { "ObjectMirror(%(_target.type.name))" }
}

class FiberMirror {
  construct new(fiber as Fiber) {
    if (!(fiber is Fiber)) Fiber.abort("Expected a Fiber.")
    _fiber = fiber
  }

  reflectee as Fiber { _fiber }
  classMirror as ClassMirror { ClassMirror.new(_fiber.type) }
  state as String { Mirror_.fiberState_(_fiber) }
  isDone as Bool { _fiber.isDone }
  error as Any { _fiber.error }

  caller as FiberMirror or Null {
    var c = Mirror_.fiberCaller_(_fiber)
    return c != null ? FiberMirror.new(c) : null
  }

  stackTrace as List(of Map) { Mirror_.fiberFrames_(_fiber) }
  frameCount as Num { stackTrace.count }

  toString as String { "FiberMirror(%(state))" }
}

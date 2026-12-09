import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

describe.each(["main", "worker"] as const)("std/mirror (%s backend)", (thread) => {
  test("ClassMirror inspects hierarchy, methods, static methods, fields, and foreign status", async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
import "std/mirror" for Mirror, ClassMirror, MethodMirror

class Base {
  construct new(a) { _a = a }
  a { _a }
  greet() { "hi" }
  static kind { "base" }
}

class Child is Base {
  construct new(a, b) {
    super(a)
    _b = b
  }
  b { _b }
  sum(x, y) { a + _b + x + y }
  [i] { i }
  [i]=(v) { v }
  static create() { Child.new(1, 2) }
}

var cm = Mirror.reflect(Child)
System.print(cm is ClassMirror)
System.print(cm.name)
System.print(cm.supertype.name)
System.print(cm.supertypes.map {|s| s.name }.join(","))
System.print(cm.isSubclassOf(Base))
System.print(cm.isSubclassOf(Object))
System.print(cm.isSubclassOf(String))
System.print(cm.isSubclassOf(Mirror.reflectClass(Base)))
System.print(cm.fieldNames.join(","))
System.print(cm.ownFieldNames.join(","))
System.print(cm.fieldCount)
System.print(cm.isForeign)
System.print(Mirror.reflectClass(String).isForeign)

System.print(cm.hasMethod("sum(_,_)"))
System.print(cm.hasMethod("greet()"))
System.print(cm.hasMethod("missing()"))
System.print(cm.hasStaticMethod("create()"))
System.print(cm.hasStaticMethod("new(_,_)"))
System.print(cm.hasStaticMethod("nope()"))

var own = cm.ownMethods.map {|m| m.signature }
System.print(own.contains("sum(_,_)"))
System.print(own.contains("greet()"))
System.print(own.contains("[_]"))
System.print(own.contains("[_]=(_)"))

var sumM = cm.method("sum(_,_)")
System.print("%(sumM.name):%(sumM.arity):%(sumM.isStatic):%(sumM.isForeign):%(sumM.module)")
var subM = cm.method("[_]=(_)")
System.print("%(subM.name):%(subM.arity)")
var strAdd = Mirror.reflectClass(String).method("+(_)")
System.print("%(strAdd.name):%(strAdd.arity):%(strAdd.isForeign)")
var ownStatics = cm.ownStaticMethods.map {|m| m.signature }
System.print(ownStatics.contains("create()"))
System.print(ownStatics.contains("kind"))
`);
      expect(rc).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe(
        [
          "true",
          "Child",
          "Base",
          "Base,Object",
          "true",
          "true",
          "false",
          "true",
          "_a,_b",
          "_b",
          "2",
          "false",
          "false",
          "true",
          "true",
          "false",
          "true",
          "true",
          "false",
          "true",
          "false",
          "true",
          "true",
          "sum:2:false:false:main",
          "[]=:2",
          "+:1:true",
          "true",
          "false",
        ].join("\n") + "\n",
      );
    } finally {
      await vm.dispose();
    }
  });

  test("ObjectMirror inspects instance fields and method support", async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
import "std/mirror" for Mirror, ObjectMirror

class Pair {
  construct new(left, right) {
    _left = left
    _right = right
  }
  swap() { Pair.new(_right, _left) }
}

var p = Pair.new("L", 42)
var om = Mirror.reflect(p)
System.print(om is ObjectMirror)
System.print(om.className)
System.print(Object.same(om.reflectee, p))
System.print(om.hasField("_left"))
System.print(om.hasField("_missing"))
System.print(om.getField("_left"))
System.print(om.getField("_right"))
System.print(om.fields.count)
System.print(om.respondsTo("swap()"))
System.print(om.respondsTo("nope()"))

var numMirror = Mirror.reflect(123)
System.print(numMirror.className)
System.print(numMirror.fields.count)
System.print(numMirror.respondsTo("+(_)"))
`);
      expect(rc).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe(
        [
          "true",
          "Pair",
          "true",
          "true",
          "false",
          "L",
          "42",
          "2",
          "true",
          "false",
          "Num",
          "0",
          "true",
        ].join("\n") + "\n",
      );
    } finally {
      await vm.dispose();
    }
  });

  test("FiberMirror inspects running, suspended, done, and aborted fibers plus caller and stack frames", async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
import "std/mirror" for Mirror, FiberMirror

var running = Mirror.reflect(Fiber.current)
System.print(running is FiberMirror)
System.print(running.state)
System.print(running.frameCount > 0)

var child = Fiber.new {
  var inner = Mirror.reflect(Fiber.current)
  System.print(inner.caller != null)
  Fiber.yield("paused")
  return "finished"
}
child.call()
var paused = Mirror.reflect(child)
System.print(paused.state)
System.print(paused.isDone)
System.print(paused.frameCount > 0)
var top = paused.stackTrace[0]
System.print(top["module"])

child.call()
System.print(paused.state)
System.print(paused.isDone)

var broken = Fiber.new { Fiber.abort("boom") }
broken.try()
var aborted = Mirror.reflect(broken)
System.print(aborted.state)
System.print(aborted.error)
`);
      expect(rc).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe(
        [
          "true",
          "running",
          "true",
          "true",
          "other",
          "false",
          "true",
          "main",
          "done",
          "true",
          "aborted",
          "boom",
        ].join("\n") + "\n",
      );
    } finally {
      await vm.dispose();
    }
  });

  test("Mirror.moduleVariables inspects loaded modules and returns null for unknown ones", async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
import "std/mirror" for Mirror
var answer = 42
var mainVars = Mirror.moduleVariables("main")
System.print(mainVars["answer"])
var mirrorVars = Mirror.moduleVariables("std/mirror")
System.print(mirrorVars.containsKey("ClassMirror"))
System.print(Mirror.moduleVariables("does/not/exist"))
`);
      expect(rc).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe("42\ntrue\nnull\n");
    } finally {
      await vm.dispose();
    }
  });

  test("Mirror validates argument types cleanly", async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
import "std/mirror" for Mirror, ClassMirror, FiberMirror
var e1 = Fiber.new { Mirror.reflectClass(123) }.try()
var e2 = Fiber.new { Mirror.reflectFiber("nope") }.try()
var e3 = Fiber.new { ClassMirror.new(String).isSubclassOf(42) }.try()
var e4 = Fiber.new { Mirror.reflect(1).getField("_x") }.try()
System.print(e1)
System.print(e2)
System.print(e3)
System.print(e4)
`);
      expect(rc).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe(
        [
          "Expected a Class.",
          "Expected a Fiber.",
          "Expected a Class or ClassMirror.",
          "Num has no field '_x'.",
        ].join("\n") + "\n",
      );
    } finally {
      await vm.dispose();
    }
  });
});

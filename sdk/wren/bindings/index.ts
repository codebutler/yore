// The Wren binding DSL's public surface: write a descriptor with the definers
// and `t`, implement it on the host with `implement`, and register it. See
// .claude/rules/wren.md § Bindings for the recipe.

export {
  NAME,
  classRef,
  constant,
  ctor,
  defineClass,
  defineEvent,
  defineService,
  defineValue,
  event,
  implement,
  instanceClass,
  instanceOf,
  method,
  prop,
  stub,
  type AnyDesc,
  type ClassDesc,
  type ClassImpl,
  type ConstDesc,
  type CtorDesc,
  type DesignRow,
  type DesignValue,
  type PropDesign,
  type EventDesc,
  type Fire,
  type Instance,
  type MethodDesc,
  type MethodsImpl,
  type PropDesc,
  type PropsImpl,
  type ServiceBinding,
  type ServiceDesc,
  type ServiceImpl,
  type TopicDesc,
  type ValueDesc,
} from "./define.ts";
export {
  t,
  type ArgsOf,
  type HostOf,
  type Params,
  type WrenCallback,
  type WrenType,
} from "./types.ts";
export { bindHost, type BindContext, type HostBindings, type WireRef } from "./dispatch.ts";
export { bindingRuntimeSource, emitWren, reachable } from "./emit-wren.ts";
